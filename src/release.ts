// Written by scripts/pin-vale.mjs. To move to another Vale, run:
//   npm run pin-vale -- 3.33.2

export interface Download {
  file: string;
  bytes: number;
  sha256: string;
}

/** The Vale that this plugin installs. */
export const VERSION = "3.33.2";
export const RELEASE = `https://github.com/vale-cli/vale/releases/download/v${VERSION}/`;

/** One for each kind of computer, and one that runs inside Obsidian on a phone. */
export const DOWNLOADS: Record<string, Download> = {
  "win32-x64": { file: "vale_3.33.2_Windows_64-bit.zip", bytes: 14230733, sha256: "ea161253a39e6a05c4d2fe3989a55e6a7b65248db5e4efff6eb2dfe53a915bb5" },
  "win32-arm64": { file: "vale_3.33.2_Windows_arm64.zip", bytes: 13043191, sha256: "5001f9e5cac3e614467a4e313982a218a4d1855381ac75d86923a136f6f0c139" },
  "darwin-x64": { file: "vale_3.33.2_macOS_64-bit.tar.gz", bytes: 14179300, sha256: "a04a27ebb579c58e6d33e283ad56a85bd01d695c2e1d5b8aa0c2b1594505ecb5" },
  "darwin-arm64": { file: "vale_3.33.2_macOS_arm64.tar.gz", bytes: 13330093, sha256: "a233d15282f7853ec3ffe6803ba6343e9c1278446e899a755cc4b01fe44b017e" },
  "linux-x64": { file: "vale_3.33.2_Linux_64-bit.tar.gz", bytes: 13997699, sha256: "ef04b950da574cc8eda6bc51293e49efae84026a6a8df7928a7f8ca0333af706" },
  "linux-arm64": { file: "vale_3.33.2_Linux_arm64.tar.gz", bytes: 12910191, sha256: "d2f15f127f6d495267775ca8ae86911adedff5f55792d53711470132ed933e69" },
  mobile: { file: "vale_3.33.2_wasm_min.tar.gz", bytes: 8411365, sha256: "0c0e7b91805f62d83edfd4773fa9f76e6a792870e66911ca0daea1aadb2d037a" }
};
