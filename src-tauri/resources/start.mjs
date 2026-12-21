import { tracingChannel } from "node:diagnostics_channel";
import { join } from "node:path";

const data = process.env.PANEL_APP_DATA;
process.env.USAGE_DB_PATH ||= join(data, "usage.sqlite");
process.env.CLOUD_IDENTITY_PATH ||= join(data, "cloud", "identity.json");

// Tauri holds the write end for its entire lifetime, including during startup.
process.stdin.once("end", () => process.exit(0)).resume();

// Signal the bound socket directly, independently of Next's log format.
tracingChannel("net.server.listen").subscribe({
  asyncStart({ server }) {
    server.once("listening", () => {
      const address = server.address();
      if (address?.address === "127.0.0.1" && address.port === Number(process.env.PORT)) {
        process.stdout.write("PANEL_READY\n");
      }
    });
  },
});

await import("./server/server.js");
