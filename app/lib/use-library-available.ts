"use client";

import { useEffect, useState } from "react";
import { isLibraryAvailable } from "./db";

/** Whether the Library can be used here: null while that's being checked. */
export function useLibraryAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    isLibraryAvailable().then((result) => {
      if (current) setAvailable(result);
    });
    return () => {
      current = false;
    };
  }, []);
  return available;
}
