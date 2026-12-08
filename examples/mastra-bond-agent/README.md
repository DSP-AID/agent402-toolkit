# Example: a Mastra agent buys a job with a seller bond and claims it when nothing arrives

A [Mastra](https://mastra.ai) `Agent` drives the real [`@agent402-dev/pay-mcp`](../../packages/pay-mcp) Bond v2 tools over MCP
(`@mastra/mcp` stdio client) and buys jobs from the demo seller in
[`packages/pay-mcp/examples/bond-v2-demo`](../../packages/pay-mcp/examples/bond-v2-demo/README.md). Two scenes, one `--serve` session:

1. **The seller does not deliver.** The agent calls `bond_v2_quote` and `bond_v2_start` with a job input containing
   `no-deliver`; the harness moves the fork clock past `deliver_by + grace` (`POST /fork/advance`); the agent calls
   `bond_v2_settle` and the program pays it back. Buyer USDC: **-0.2 at open, +0.7 at settle** (its 0.2 deposit plus the
   seller's 0.5 bond), net **+0.5**.
2. **The seller delivers.** The agent calls `bond_v2_result` (the delivered work is verified against the output hash the
   seller committed on chain), then `bond_v2_accept` and `bond_v2_settle`. Buyer USDC: net **-2.5** (the price).

The script prints `all checks passed` when every balance matches; it exits non-zero otherwise. No mainnet mode, no real
funds: everything runs against a local Surfpool fork of mainnet with the throwaway wallets the demo creates.

## You need
- Node.js 20 or newer
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started) forking mainnet: `surfpool start --network mainnet --no-tui`
- An OpenAI-compatible chat endpoint (any model with tool calling); this example was run with a local
  `qwen4-35b-a3b-ud-q4_k_xl` served via llama.cpp

## Run
Three terminals, the first two from the repository root:

1. `surfpool start --network mainnet --no-tui` (leave it running)
2. `npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve` (leave it running; it prints the path of an
   `mcp-config.json` in a temp folder — that file points at a throwaway buyer key, do not commit it)
3. ```
   cd examples/mastra-bond-agent && npm install
   OPENAI_BASE_URL=<your endpoint>/v1 OPENAI_API_KEY=<key or anything> \
   npx tsx src/index.ts <path to the mcp-config.json printed in terminal 2>
   ```

Options: `BOND_AGENT_MODEL` (default `openai/qwen4-35b-a3b-ud-q4_k_xl`; any model id your endpoint serves),
`OPENAI_BASE_URL`, `OPENAI_API_KEY`. The demo seller defaults to `http://127.0.0.1:8791` (`BOND_DEMO_PORT`).

## What the example does with the MCP config
It reads `command`, `args` and `env` from the `agent402-pay` server in `mcp-config.json` and passes them unchanged to
`MCPClient`, adding `"X402_BOND_CONFIRM_ABOVE_USD": "3"` so the 2.5 USDC demo purchase does not need an MCP elicitation
form (every other env value is kept). With the server key `pay`, the tools are named `pay_bond_v2_quote`,
`pay_bond_v2_start`, `pay_bond_v2_result`, `pay_bond_v2_accept`, `pay_bond_v2_settle` and `pay_wallet_status`.

The buyer USDC figures are read by the harness through a direct `pay_wallet_status` tool call (deterministic, not through
the LLM); the agent itself decides which Bond v2 tools to call in which order. The deal address for `/fork/advance` is
taken from the `bond_v2_start` result the agent received.

Pinned versions: `@mastra/core` 1.87.0, `@mastra/mcp` 2.12.0, `@ai-sdk/openai` 2.0.32, `zod` 4.3.6,
`tsx` 4.23.15, `typescript` 5.9.3, `@types/node` 22.20.5.