import type { ServerMessage } from "@zashiki/shared";
import { useEffect, useState } from "react";

import type { ControlStatus } from "../ws/control.js";

export interface UpdateStatusSource {
  onMessage(fn: (m: ServerMessage) => void): () => void;
  onStatus(fn: (s: ControlStatus) => void): () => void;
}

/**
 * Whether the server reports a self-update in progress (`update.status` running/relaunching). The
 * outcome is broadcast once and not replayed on connect, so a reconnect clears it rather than leave
 * it on for good; an update still running sends running/relaunching again as it moves on.
 */
export function useUpdateInProgress(control: UpdateStatusSource): boolean {
  const [inProgress, setInProgress] = useState(false);

  useEffect(() => {
    const offMessage = control.onMessage((m) => {
      if (m.t !== "update.status") return;
      setInProgress(m.state === "running" || m.state === "relaunching");
    });
    const offStatus = control.onStatus((s) => {
      if (s === "open") setInProgress(false);
    });
    return () => {
      offMessage();
      offStatus();
    };
  }, [control]);

  return inProgress;
}
