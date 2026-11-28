import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // On your own machine, a stray lockfile higher up (for example in the home
  // folder) makes Next treat that whole folder as the project and watch all of
  // it, which eats gigabytes of memory. Vercel manages this itself.
  turbopack: process.env.VERCEL ? {} : { root: path.resolve(__dirname) },
};

export default nextConfig;
