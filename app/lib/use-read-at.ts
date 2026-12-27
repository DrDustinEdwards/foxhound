import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";

// The server's read time on first load, then the time each navigation, form or revalidation finishes.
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
