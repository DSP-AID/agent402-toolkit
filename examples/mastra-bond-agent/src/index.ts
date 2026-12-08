// A Mastra agent buys a job from the Agent402 demo seller over MCP (pay-mcp Bond v2 tools).
// Scene 1: the seller does not deliver -> the buyer claims its deposit back plus the seller bond.
// Scene 2: the seller delivers -> the buyer verifies the work against the on-chain output hash, accepts and pays.
// Both scenes share one `demo.ts --serve` session; pass its mcp-config.json path as argv[2].
import { readFileSync } from 'node:fs';
import { Agent } from '@mastra/core/agent';
import { MCPClient } from '@mastra/mcp';

const SELLER = 'http://127.0.0.1:8791'; // demo seller default port (BOND_DEMO_PORT)
const MODEL = process.env.BOND_AGENT_MODEL ?? 'openai/qwen4-35b-a3b-ud-q4_k_xl';

let failed = 0;
function check(ok: boolean, label: string) {
  console.log(`  [${ok ? 'ok' : 'FAIL'}] ${label}`);
  if (!ok) failed++;
}

// A pay-mcp tool answers with a raw MCP CallToolResult ({ content: [{ type: 'text', text }] }); parse its JSON.
function toolJson(result: unknown): any {
  const r = result as any;
  if (r && Array.isArray(r.content)) {
    const text = r.content.find((c: any) => c.type === 'text')?.text;
    return text ? JSON.parse(text) : null;
  }
  return r;
}

async function main() {
  const configPath = process.argv[2];
  if (!configPath) {
    console.error('usage: npx tsx src/index.ts <mcp-config.json printed by demo.ts --serve>');
    process.exit(2);
  }
  const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
  const srv = cfg.mcpServers?.['agent402-pay'];
  if (!srv) throw new Error('mcp-config.json has no "agent402-pay" server');

  console.log('== mastra-bond-agent: a Mastra agent buys a job with a seller bond ==');
  console.log('framework: Mastra Agent + @mastra/mcp driving the pay-mcp Bond v2 tools');
  console.log(`model: ${MODEL}`);
  console.log(`seller: ${SELLER} (packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve)`);
  // X402_BOND_CONFIRM_ABOVE_USD=3 keeps every other env value and lets purchases below 3 USD skip MCP elicitation.
  console.log('mcp env used (X402_BOND_CONFIRM_ABOVE_USD=3 added):');
  console.log(JSON.stringify({ ...srv.env, X402_BOND_CONFIRM_ABOVE_USD: '3' }, null, 2));

  const mcp = new MCPClient({
    id: 'mastra-bond-agent',
    servers: { pay: { command: srv.command, args: srv.args, env: { ...srv.env, X402_BOND_CONFIRM_ABOVE_USD: '3' } } },
  });
  try {
    const tools = await mcp.listTools();
    const agent = new Agent({
      id: 'bond-buyer',
      name: 'Bond Buyer',
      instructions: 'You are a buyer agent. You buy jobs from the Agent402 demo seller over MCP with the pay_bond_v2_* tools. Follow the steps exactly and use the tool names as given.',
      model: { id: MODEL as `${string}/${string}`, url: process.env.OPENAI_BASE_URL, apiKey: process.env.OPENAI_API_KEY, api: 'chat' },
      tools,
    });

    // Harness-side direct tool call (deterministic, not through the LLM).
    const call = async (name: string, args: Record<string, unknown>) =>
      toolJson(await (tools as Record<string, { execute(input: unknown): Promise<unknown> }>)[name].execute(args));
    const buyerUsdc = async () => {
      const v = parseFloat(String((await call('pay_wallet_status', {})).balances?.USDC));
      if (!Number.isFinite(v)) throw new Error('wallet_status: USDC balance unavailable (is the local RPC up?)');
      return v;
    };

    // Run the agent and collect the JSON every tool it called returned.
    const run = async (prompt: string, maxSteps = 6) => {
      const res = await agent.generate(prompt, { maxSteps });
      console.log(`[agent] ${res.text}`);
      return res.toolResults.map((t: any) => toolJson(t.payload?.result)).filter(Boolean);
    };
    const openedDeal = (jsons: any[]) => jsons.find((j) => j?.result === 'opened' && typeof j.deal === 'string')?.deal as string | undefined;

    // --- scene 1: the seller does not deliver --------------------------------
    console.log('\n== scene 1: buy a job the seller will not deliver ==');
    const b0 = await buyerUsdc();
    console.log(`buyer USDC before: ${b0}`);
    const s1 = await run(
      `Buy this job. Step 1: call pay_bond_v2_quote with {"url": "${SELLER}"}. ` +
        `Step 2: call pay_bond_v2_start with {"url": "${SELLER}", "input": "Agent402 demo: not delivered (no-deliver)"}. ` +
        `Use the base URL exactly as given; the tools append /quote and /open themselves. Then report the deal address from the start result.`,
    );
    const deal1 = openedDeal(s1);
    check(!!deal1, `scene 1: the agent opened a deal${deal1 ? ` (${deal1})` : ' - no deal found'}`);
    if (!deal1) throw new Error('scene 1: no deal was opened');
    const b1 = await buyerUsdc();
    console.log(`buyer USDC after open: ${b1}`);
    check(Math.abs(b0 - b1 - 0.2) < 1e-9, 'scene 1: buyer paid its 0.2 deposit at open (expected -0.2)');

    console.log(`harness: POST ${SELLER}/fork/advance {"deal":"${deal1}"} to move the fork clock past deliver_by + grace`);
    const adv = await fetch(`${SELLER}/fork/advance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deal: deal1 }),
    }).then((r) => r.json());
    console.log(`harness: fork clock moved to ${adv.clock}`);

    const s1b = await run(`The seller did not deliver and the deadline passed. Call pay_bond_v2_settle with {"deal": "${deal1}"} and report the result field.`);
    check(s1b.some((j) => j?.result === 'done'), 'scene 1: settle + claim done by the buyer tool, no human step');
    const b2 = await buyerUsdc();
    console.log(`buyer USDC after settle: ${b2}`);
    check(Math.abs(b2 - b1 - 0.7) < 1e-9, 'scene 1: buyer recovered 0.7 USDC (deposit + seller bond) at settle');
    check(Math.abs(b2 - b0 - 0.5) < 1e-9, 'scene 1: buyer net +0.5 USDC');

    // --- scene 2: the seller delivers ----------------------------------------
    console.log('\n== scene 2: buy a job the seller delivers ==');
    const b3 = await buyerUsdc();
    console.log(`buyer USDC before: ${b3}`);
    const s2 = await run(
      `Buy this job. Step 1: call pay_bond_v2_quote with {"url": "${SELLER}"}. ` +
        `Step 2: call pay_bond_v2_start with {"url": "${SELLER}", "input": "Agent402 demo: delivered"}. ` +
        `Use the base URL exactly as given; the tools append /quote and /open themselves. Then report the deal address from the start result.`,
    );
    const deal2 = openedDeal(s2);
    check(!!deal2, `scene 2: the agent opened a deal${deal2 ? ` (${deal2})` : ' - no deal found'}`);
    if (!deal2) throw new Error('scene 2: no deal was opened');

    const s2b = await run(
      `The seller delivered this job (deal ${deal2}). ` +
        `Step 1: call pay_bond_v2_result with {"url": "${SELLER}", "deal": "${deal2}"} - it verifies the work against the on-chain output hash. ` +
        `Step 2: if verified, call pay_bond_v2_accept with {"url": "${SELLER}", "deal": "${deal2}"}. ` +
        `Step 3: call pay_bond_v2_settle with {"deal": "${deal2}"}. Report the result field of each step.`,
      8,
    );
    check(s2b.some((j) => j?.result === 'verified'), 'scene 2: delivery verified against the on-chain output hash');
    check(s2b.some((j) => j?.result === 'accepted'), 'scene 2: accepted and the balance was paid');
    check(s2b.some((j) => j?.result === 'done'), 'scene 2: seller share claimed, deal closed');
    const b4 = await buyerUsdc();
    console.log(`buyer USDC after: ${b4}`);
    check(Math.abs(b3 - b4 - 2.5) < 1e-9, 'scene 2: buyer net -2.5 USDC (the price)');

    console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
    process.exitCode = failed ? 1 : 0;
  } finally {
    await mcp.disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
