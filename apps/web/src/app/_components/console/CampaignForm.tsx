"use client";

import { Alert, Button, Checkbox, FormField, Input, Select, Textarea } from "@delulu/ui";
import { type FormEvent, useState } from "react";
import { api } from "../../_lib/api";
import { localToIso, moneyText, promoErrorText, rupeesToPaise } from "../../_lib/promotions";

const REASON = { min: 5, max: 500 } as const;

interface Limits {
  percentMin: number;
  percentMax: number;
  budgetMaxPaise: string;
  windowMaxDays: number;
}

/**
 * Proposes a platform campaign (PRD R6.4): a name, percent or flat, an optional minimum spend, a budget cap, a window, an
 * optional redemption cap and a code (typed for a public campaign, generated for a private one). Nothing exists until the
 * Super Admin's 24-hour queue has run it; it can be cancelled until then. Money is typed in whole rupees and sent as whole
 * paise (a decimal string); the server and the database check every bound again.
 */
export function CampaignForm({
  limits,
  delayText,
  onProposed,
}: {
  limits: Limits;
  delayText: string;
  onProposed: (text: string) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"PERCENT" | "FLAT">("FLAT");
  const [value, setValue] = useState("");
  const [minSpend, setMinSpend] = useState("");
  const [budget, setBudget] = useState("");
  const [starts, setStarts] = useState("");
  const [ends, setEnds] = useState("");
  const [cap, setCap] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedName = name.trim();
  const valuePaise = kind === "FLAT" ? rupeesToPaise(value) : null;
  const percent = /^[1-9][0-9]{0,2}$/.test(value.trim()) ? Number(value.trim()) : null;
  const budgetPaise = rupeesToPaise(budget);
  const minSpendPaise = minSpend.trim() === "" ? "0" : rupeesToPaise(minSpend, true);
  const startsIso = localToIso(starts);
  const endsIso = localToIso(ends);
  const capText = cap.trim();
  const reasonLength = [...reason.trim()].length;

  const problems = {
    name: !/^[A-Za-z0-9][A-Za-z0-9 '&.,()-]{2,59}$/.test(trimmedName)
      ? "3 to 60 letters, digits, spaces and . , & ( ) - ' characters."
      : null,
    value:
      kind === "PERCENT"
        ? percent === null || percent < limits.percentMin || percent > limits.percentMax
          ? `A whole percent from ${limits.percentMin} to ${limits.percentMax}.`
          : null
        : valuePaise === null
          ? "Whole rupees above zero."
          : null,
    budget:
      budgetPaise === null || BigInt(budgetPaise) > BigInt(limits.budgetMaxPaise)
        ? `Whole rupees from 100 up to ${moneyText(limits.budgetMaxPaise)}.`
        : kind === "FLAT" && valuePaise !== null && BigInt(valuePaise) > BigInt(budgetPaise)
          ? "A flat discount cannot be larger than the budget."
          : null,
    minSpend: minSpendPaise === null ? "Whole rupees, or leave empty." : null,
    window:
      startsIso === null || endsIso === null
        ? "Choose a start and an end."
        : Date.parse(endsIso) <= Date.parse(startsIso)
          ? "It must end after it starts."
          : Date.parse(endsIso) - Date.parse(startsIso) > limits.windowMaxDays * 86_400_000
            ? `A campaign runs for at most ${limits.windowMaxDays} days.`
            : null,
    cap:
      capText !== "" && !/^[1-9][0-9]{0,8}$/.test(capText)
        ? "A whole number above zero, or leave empty."
        : null,
    code: isPublic && !/^[A-Za-z0-9]{4,16}$/.test(code.trim()) ? "4 to 16 letters or digits." : null,
    reason:
      reasonLength < REASON.min
        ? `Give a reason of at least ${REASON.min} characters.`
        : reasonLength > REASON.max
          ? `Use ${REASON.max} characters or fewer.`
          : null,
  };
  const invalid = Object.values(problems).some((p) => p !== null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShown(true);
    setError(null);
    if (invalid) return;
    setBusy(true);
    try {
      await api("/api/v1/admin/promotions", {
        method: "POST",
        body: {
          name: trimmedName,
          kind,
          value: kind === "PERCENT" ? String(percent) : valuePaise,
          minSpendPaise,
          budgetPaise,
          startsAt: startsIso,
          endsAt: endsIso,
          maxRedemptions: capText === "" ? null : capText,
          isPublic,
          code: isPublic ? code.trim().toUpperCase() : null,
          reason: reason.trim(),
        },
      });
      for (const set of [
        setName,
        setValue,
        setMinSpend,
        setBudget,
        setStarts,
        setEnds,
        setCap,
        setCode,
        setReason,
      ])
        set("");
      setIsPublic(false);
      setShown(false);
      onProposed(
        `Proposed: create campaign ${trimmedName}. It is created after ${delayText}, unless you cancel it.`,
      );
    } catch (e) {
      setError(promoErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Propose a campaign"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-3"
    >
      <FormField label="Name" required error={shown ? problems.name : null}>
        {(control) => (
          <Input {...control} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        )}
      </FormField>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField label="Discount type" required>
          {(control) => (
            <Select {...control} value={kind} onChange={(e) => setKind(e.target.value as "PERCENT" | "FLAT")}>
              <option value="FLAT">Flat amount (whole rupees)</option>
              <option value="PERCENT">Percent</option>
            </Select>
          )}
        </FormField>
        <FormField
          label={kind === "PERCENT" ? "Percent off" : "Rupees off"}
          required
          error={shown ? problems.value : null}
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </FormField>
        <FormField
          label="Budget cap (whole rupees)"
          required
          hint="The most the platform will give away in total."
          error={shown ? problems.budget : null}
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          )}
        </FormField>
        <FormField label="Minimum spend (whole rupees)" error={shown ? problems.minSpend : null}>
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              value={minSpend}
              onChange={(e) => setMinSpend(e.target.value)}
            />
          )}
        </FormField>
        <FormField label="Starts" required error={shown ? problems.window : null}>
          {(control) => (
            <Input
              {...control}
              type="datetime-local"
              value={starts}
              onChange={(e) => setStarts(e.target.value)}
            />
          )}
        </FormField>
        <FormField label="Ends" required>
          {(control) => (
            <Input
              {...control}
              type="datetime-local"
              value={ends}
              onChange={(e) => setEnds(e.target.value)}
            />
          )}
        </FormField>
        <FormField
          label="Redemption cap"
          hint="Optional. Each player can redeem it once either way."
          error={shown ? problems.cap : null}
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              value={cap}
              onChange={(e) => setCap(e.target.value)}
            />
          )}
        </FormField>
      </div>
      <Checkbox
        label="Public code (you choose it). Otherwise a private 16-symbol code is generated."
        checked={isPublic}
        onChange={(e) => setIsPublic(e.target.checked)}
      />
      {isPublic ? (
        <FormField
          label="Code"
          required
          hint="4 to 16 letters or digits."
          error={shown ? problems.code : null}
        >
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={16}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </FormField>
      ) : null}
      <FormField
        label="Reason"
        required
        hint={`${reasonLength} of ${REASON.max} characters. It is kept in the audit log; no links or contact details.`}
        error={shown ? problems.reason : null}
      >
        {(control) => (
          <Textarea {...control} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        )}
      </FormField>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Button type="submit" disabled={busy} className="self-start" aria-label="Propose campaign">
        Propose campaign
      </Button>
    </form>
  );
}
