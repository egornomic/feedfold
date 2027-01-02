import { createApiClient } from "../../src/client/api/api-client.js";
import { desktopRuntime } from "../../src/client/api/desktop-api.js";
import type { DesktopApi } from "../../src/desktop/api.js";
import type { FeedfoldDesktopBridge } from "../../src/shared/desktop.js";

export function desktopBridge(application: DesktopApi): FeedfoldDesktopBridge {
  return {
    invoke: (request) => application.invoke(request),
    onDataChanged: (listener) => application.onDataChanged(listener),
    exportOpml: async () => {
      throw new Error("Export needs the native save dialog");
    },
  };
}

export function desktopReader(application: DesktopApi) {
  return createApiClient(desktopRuntime(desktopBridge(application)));
}
