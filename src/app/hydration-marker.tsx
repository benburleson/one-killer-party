"use client";

import { useEffect } from "react";

// Marks the document once React has hydrated the root, so tests can wait on hydration
// instead of elapsed time. Carries no data.
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return null;
}
