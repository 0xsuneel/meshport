require('@nomicfoundation/hardhat-toolbox')
require('dotenv').config()

const ADMIN_PRIVATE_KEY = process.env.ADMIN_PRIVATE_KEY || ''

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    compilers: [{
      version: '0.8.20',
      settings: {
        optimizer: { enabled: true, runs: 200 },
        // solc 0.8.20 targets "shanghai" by default, which emits PUSH0. Arc
        // Testnet used to reject it, so contracts are pinned to "paris", the
        // same setting contracts/README.md gives for deploying through Remix.
        evmVersion: 'paris',
      },
    }],
    overrides: {
      // The deployed router (same CREATE2 address on every chain) is a
      // "shanghai" build. Changing this setting, or anything in the source
      // file (even a comment: its hash is in the bytecode), changes that address.
      'contracts/MeshPortRouter.sol': {
        version: '0.8.20',
        settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'shanghai' },
      },
    },
  },
  networks: {
    arcTestnet: {
      url: 'https://rpc.testnet.arc.io',
      chainId: 5042002,
      accounts: ADMIN_PRIVATE_KEY ? [ADMIN_PRIVATE_KEY] : [],
    },
    // Source chains for MeshPortRouter (contracts/deploy-router-all.cjs).
    ethereumSepolia: {
      url: process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
      chainId: 11155111,
      accounts: ADMIN_PRIVATE_KEY ? [ADMIN_PRIVATE_KEY] : [],
    },
    baseSepolia: {
      url: process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org',
      chainId: 84532,
      accounts: ADMIN_PRIVATE_KEY ? [ADMIN_PRIVATE_KEY] : [],
    },
  },
  paths: {
    sources:   './contracts',
    artifacts: './contracts/artifacts',
    cache:     './contracts/cache',
  },
}
