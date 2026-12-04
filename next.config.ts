import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    return [
      { source: "/offline-sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
      { source: "/offline/:path*", headers: [
        { key: "Cache-Control", value: "no-cache" }, { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" },
      ] },
    ];
  },
  // PDF.js loads its server worker relative to its own module. Bundling it
  // relocates that module into .next/chunks, where pdf.worker.mjs is absent.
  // Keep native Node resolution on the server; browser previews still bundle.
  serverExternalPackages: ["pdfjs-dist"],
  outputFileTracingIncludes: {
    "/api/pdf-assets/*": ["./node_modules/pdfjs-dist/standard_fonts/**/*", "./node_modules/pdfjs-dist/cmaps/**/*", "./node_modules/pdfjs-dist/wasm/**/*"],
  },
  // Next.js blocks cross-origin requests to the dev server by default —
  // only `localhost` is allowed unless explicitly listed here. Needed to
  // test on a phone/other device over the LAN during development; has no
  // effect on a production build/deploy (`next build`/`next start`),
  // where this restriction doesn't apply at all.
  allowedDevOrigins: ["192.168.254.104"],
  // Server Actions default to a 1MB request body — the Import Bill of
  // Materials modal (extractBomFromFile, lib/bom-import/actions.ts)
  // uploads a PDF/photo through a Server Action call, so
  // anything past a tiny file trips that default. Set comfortably above
  // that action's own MAX_FILE_BYTES (15mb) to leave room for
  // multipart/form-data's own boundary/header overhead — see this
  // option's own doc comment in node_modules/next/dist/docs for why that
  // overhead matters right at the edge of the limit.
  experimental: {
    // The offline log route accepts six 5 MB photos and bounds the payload itself.
    proxyClientMaxBodySize: "32mb",
    serverActions: {
      bodySizeLimit: "20mb",
    },
  },
};

export default nextConfig;
