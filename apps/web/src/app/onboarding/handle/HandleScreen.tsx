"use client";

import { HandleForm } from "@delulu/ui";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { describeError } from "../../_lib/api";
import { useGateway } from "../../_lib/gateway-context";
import { advanceTo } from "../../_lib/onboarding-flow";
import { useArrival } from "../../_lib/use-arrival";

export function HandleScreen() {
  const gateway = useGateway();
  const router = useRouter();
  const { ready, headingRef } = useArrival(3);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  const loadSuggestions = useCallback(
    (typed?: string) => {
      void gateway.suggestHandles(typed).then(setSuggestions);
    },
    [gateway],
  );

  useEffect(() => {
    if (ready) loadSuggestions();
  }, [ready, loadSuggestions]);

  if (!ready) return null;

  return (
    <HandleForm
      headingRef={headingRef}
      pending={pending}
      error={error}
      suggestions={suggestions}
      onMoreSuggestions={() => loadSuggestions()}
      onSuggest={loadSuggestions}
      onCheck={(handle) => gateway.checkHandle(handle)}
      onSubmit={async (handle) => {
        setPending(true);
        setError(null);
        try {
          await gateway.chooseHandle(handle);
          advanceTo(4);
          router.push("/onboarding/birthdate");
        } catch (err) {
          setError(describeError(err));
        } finally {
          setPending(false);
        }
      }}
    />
  );
}
