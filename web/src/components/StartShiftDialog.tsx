import { AlertTriangle, Play } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../api/client.ts';
import { SHIFT_LIMITS, type Repository, type ShiftConfig, type ShiftView } from '../api/types.ts';
import { duration } from '../lib/format.ts';
import { explain } from '../lib/messages.ts';
import { Dialog } from './Dialog.tsx';
import { Badge, Button, Field, Input, cx } from './ui.tsx';

type NumericKey = keyof typeof SHIFT_LIMITS;
const FIELDS: { key: NumericKey; label: string; hint: (value: number) => string; seconds?: boolean }[] = [
  { key: 'durationSeconds', label: 'Shift duration (s)', hint: (value) => `Deadline ${duration(value * 1000)} after start`, seconds: true },
  { key: 'discoverySeconds', label: 'Discovery interval (s)', hint: (value) => `Poll GitHub every ${duration(value * 1000)}`, seconds: true },
  { key: 'jobTimeoutSeconds', label: 'Job timeout (s)', hint: (value) => `Each job may run ${duration(value * 1000)}`, seconds: true },
  { key: 'maxJobs', label: 'Max jobs', hint: () => 'Pull request revisions selected this shift' },
  { key: 'maxRetries', label: 'Max retries', hint: () => 'Retries per interrupted job' },
  { key: 'maxModelRequests', label: 'Model request budget', hint: () => 'Hard ceiling across all specialists' },
];

const DEFAULTS: Record<NumericKey, string> = {
  durationSeconds: '3600', discoverySeconds: '300', jobTimeoutSeconds: '900', maxJobs: '3', maxRetries: '1', maxModelRequests: '12',
};

export function validateShiftForm(values: Record<NumericKey, string>, repositories: string[]) {
  const errors: Partial<Record<NumericKey | 'repositories', string>> = {};
  if (repositories.length === 0) errors.repositories = 'Select at least one registered repository.';
  if (repositories.length > 100) errors.repositories = 'A shift can cover at most 100 repositories.';
  const config: Partial<ShiftConfig> = { repositories };
  for (const { key } of FIELDS) {
    const [min, max] = SHIFT_LIMITS[key];
    const raw = values[key].trim();
    const value = Number(raw);
    if (raw === '' || !Number.isSafeInteger(value)) errors[key] = 'Enter a whole number.';
    else if (value < min || value > max) errors[key] = `Allowed range is ${min}–${max.toLocaleString('en-US')}.`;
    else config[key] = value;
  }
  return Object.keys(errors).length ? { ok: false as const, errors } : { ok: true as const, config: config as ShiftConfig };
}

export function StartShiftDialog({ repositories, onClose, onStarted }: {
  repositories: Repository[]; onClose: () => void; onStarted: (view: ShiftView) => void;
}) {
  const [values, setValues] = useState(DEFAULTS);
  const [selected, setSelected] = useState<string[]>(() => repositories.filter((repo) => repo.enabled).map((repo) => repo.name));
  const [errors, setErrors] = useState<Partial<Record<NumericKey | 'repositories', string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = useId();

  async function submit() {
    setFailure(null);
    const result = validateShiftForm(values, selected);
    if (!result.ok) { setErrors(result.errors); return; }
    setErrors({});
    setBusy(true);
    try {
      onStarted(await api.startShift(result.config));
    } catch (error) {
      setFailure(explain(error));
      setBusy(false);
    }
  }

  const toggle = (name: string) => setSelected((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name]);

  return (
    <Dialog
      title="Start a maintenance shift"
      subtitle="The scheduler discovers pull requests, runs the repair workflow and publishes a morning brief."
      onClose={onClose}
      busy={busy}
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" icon={<Play className="size-3.5" />} busy={busy} onClick={submit}>Start shift</Button>
      </>}
    >
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }} noValidate className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-xs font-medium text-ink-2">Repositories</legend>
          {repositories.length === 0 ? (
            <p className="text-xs text-ink-3">Register a repository first. Shifts can only cover registered repositories.</p>
          ) : (
            <div className="space-y-1.5">
              {repositories.map((repo) => (
                <label key={repo.id} className={cx('flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-[13px] transition-colors',
                  selected.includes(repo.name) ? 'border-gold-line bg-gold-soft/50' : 'border-line hover:border-line-strong')}>
                  <input type="checkbox" className="accent-[#D6BC87]" checked={selected.includes(repo.name)} onChange={() => toggle(repo.name)} />
                  <span className="font-mono text-[12px] text-ink">{repo.name}</span>
                  {!repo.enabled && <Badge tone="muted" className="ml-auto">Paused</Badge>}
                </label>
              ))}
            </div>
          )}
          {errors.repositories && <p className="mt-1.5 text-xs text-bad" role="alert">{errors.repositories}</p>}
        </fieldset>
        <div className="grid grid-cols-2 gap-4">
          {FIELDS.map(({ key, label, hint }) => {
            const value = Number(values[key]);
            return (
              <Field key={key} label={label} htmlFor={`${base}-${key}`} error={errors[key]} hint={Number.isFinite(value) ? hint(value) : undefined}>
                <Input id={`${base}-${key}`} inputMode="numeric" value={values[key]} invalid={!!errors[key]}
                  onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} className="font-mono" />
              </Field>
            );
          })}
        </div>
        <div className="flex gap-2.5 rounded-md border border-gold-line bg-gold-soft px-3 py-2.5 text-xs leading-relaxed text-ink-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-gold" />
          This starts real work: Tirion specialists run against the selected repositories and consume model requests up to the budget.
          Tywin never pushes, merges or applies patches.
        </div>
        {failure && <p className="text-xs text-bad" role="alert">{failure}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
