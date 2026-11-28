import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    // Without this, a stray lockfile higher up (for example in the home folder)
    // makes Next treat that whole folder as the project and watch all of it.
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
