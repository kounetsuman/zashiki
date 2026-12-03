import type { Notification } from "@zashiki/shared";
import { useCallback, useRef, useState } from "react";

import {
  type LocalNotice,
  replaceLocalNotice,
} from "../state/local-notices.js";

export interface LocalNotices {
  localNotices: readonly Notification[];
  showLocalNotice(key: string, notice: LocalNotice): void;
}

/** Toasts this window raises on its own, for the shared Toaster (see `replaceLocalNotice`). */
export function useLocalNotices(): LocalNotices {
  const [localNotices, setLocalNotices] = useState<readonly Notification[]>([]);
  const seq = useRef(0);
  const showLocalNotice = useCallback(
    (key: string, notice: LocalNotice): void => {
      seq.current += 1;
      const id = seq.current;
      setLocalNotices((prev) =>
        replaceLocalNotice(prev, key, notice, id, Date.now()),
      );
    },
    [],
  );
  return { localNotices, showLocalNotice };
}
