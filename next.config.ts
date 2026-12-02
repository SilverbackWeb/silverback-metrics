import type { NextConfig } from "next";
const config: NextConfig = {
  // The lead sheet CSV (Setup → Import past leads) carries each lead's raw form payload, so it can pass the 1 MB default.
  experimental: { serverActions: { bodySizeLimit: "10mb" } },
  async headers() {
    return [{ source: "/t.js", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }, { key: "Access-Control-Allow-Origin", value: "*" }] }];
  },
};
export default config;
