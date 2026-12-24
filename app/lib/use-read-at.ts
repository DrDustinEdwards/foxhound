import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";

// When the page's data was last read: the server's time on the first load, then each time a
// navigation, a form or a revalidation finishes (every one re-runs the page's loader).
export function useReadAt(serverReadAt: number): number {
  const [readAt, setReadAt] = useState(serverReadAt);
  const navigation = useNavigation();
  const { key } = useLocation();
  const wasBusy = useRef(false);
  useEffect(() => {
    if (navigation.state !== "idle") {
      wasBusy.current = true;
    } else if (wasBusy.current) {
      wasBusy.current = false;
      setReadAt(Date.now());
    }
  }, [navigation.state, key]);
  return readAt;
}

/** The app shell's read time, for the pages under it; null outside the app (the admin shell shows its own). */
export const ReadAtContext = createContext<number | null>(null);

const STALE_MS = 60_000;

/** The read time once the page's data is a minute old (a tab left open), and null until then. */
export function useStaleReadAt(): number | null {
  const readAt = useContext(ReadAtContext);
  const [staleAt, setStaleAt] = useState<number | null>(null);
  useEffect(() => {
    if (readAt === null) return;
    const t = setTimeout(() => setStaleAt(readAt), Math.max(0, readAt + STALE_MS - Date.now()));
    return () => clearTimeout(t);
  }, [readAt]);
  return staleAt === readAt ? readAt : null;
}
