const apiOrigin = process.env.RELAY_API_ORIGIN ?? "http://localhost:8080";

export default (phase) => phase === "phase-development-server"
  ? { async rewrites() { return [{ source: "/api/:path*", destination: apiOrigin + "/api/:path*" }]; } }
  : { output: "export" };
