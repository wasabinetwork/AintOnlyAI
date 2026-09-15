// Robinhood Chain — Arbitrum L2, ETH native gas, chainId 4663.
// Docs: https://docs.robinhood.com/chain/connecting/
export const ROBINHOOD_MAINNET = {
  id: 4663,
  hex: "0x1237",
  name: "Robinhood",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    // Alchemy (recommended) + public fallback; operator sets RPC_ROBINHOOD to the Alchemy URL.
    default: {
      http: [
        "https://robinhood-mainnet.g.alchemy.com/v2/alch_oTBCWtBP5QNHamSCmISCu",
        "https://rpc.mainnet.chain.robinhood.com",
      ],
    },
  },
  blockExplorers: {
    default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" },
  },
} as const;

export const ROBINHOOD_TESTNET = {
  id: 46630,
  hex: "0xB62E",
  name: "Robinhood Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://robinhood-testnet.g.alchemy.com/v2/demo", "https://rpc.testnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://explorer.testnet.chain.robinhood.com" } },
} as const;
