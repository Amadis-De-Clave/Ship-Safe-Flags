import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type Keycloak from 'keycloak-js';
import { countryEditor, updateCountryRules } from './attributeRules';
import type { AttributeRule } from './attributeRules';
import './App.css';

type Env = 'dev' | 'staging' | 'prod';

type Config = {
  enabled: boolean;
  killSwitch: boolean;
  allowlist: string[];
  denylist: string[];
  attributeRules: AttributeRule[];
  percentageRollout: number;
  salt: string;
  allowEmails?: string[];
  denyEmails?: string[];
  allowEmailDomains?: string[];
  denyEmailDomains?: string[];
};

const csv = (value: FormDataEntryValue | null) => String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean);

type Flag = {
  key: string;
  name: string;
  description: string;
  environments: Record<Env, { version: number; config: Config }>;
};

type Audit = {
  id: number;
  environment: Env;
  version: number;
  actor: string;
  reason: string;
  createdAt: string;
  afterConfig: Config;
};

const defaultConfig = (key: string, env: Env): Config => ({
  enabled: false,
  killSwitch: false,
  allowlist: [],
  denylist: [],
  attributeRules: [],
  percentageRollout: 0,
  salt: `${key}-${env}`
});

function App({ keycloak }: { keycloak: Keycloak }) {
  const [flags, setFlags] = useState<Flag[]>([]);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [selectedEnv, setSelectedEnv] = useState<Env>('dev');
  const [audit, setAudit] = useState<Audit[]>([]);
  const [createKey, setCreateKey] = useState('new-checkout');
  const [createName, setCreateName] = useState('New Checkout');
  const [createDescription, setCreateDescription] = useState('');
  const [evalUser, setEvalUser] = useState('user_123');
  const [evalEmail, setEvalEmail] = useState('');
  const [saveError, setSaveError] = useState('');
  const [rollbackReason, setRollbackReason] = useState('');
  const [rollbackError, setRollbackError] = useState('');
  const [rollingBack, setRollingBack] = useState(false);
  const [evalCountry, setEvalCountry] = useState('US');
  const [evalResult, setEvalResult] = useState<any>(null);
  const [loadError, setLoadError] = useState('');

  const selectedFlag = useMemo(() => flags.find((f) => f.key === selectedKey), [flags, selectedKey]);
  const selectedState = selectedFlag?.environments[selectedEnv];
  const country = selectedState ? countryEditor(selectedState.config.attributeRules) : null;

  const adminFetch = async (url: string, init: RequestInit = {}) => {
    await keycloak.updateToken(30);
    if (!keycloak.token) throw new Error('Sign-in expired');
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${keycloak.token}`);
    return fetch(url, { ...init, headers });
  };

  const refreshFlags = async () => {
    const response = await adminFetch('/api/admin/flags');
    if (!response.ok) throw new Error(`Could not load switches (HTTP ${response.status})`);
    const body = await response.json();
    setFlags(body);
    if (!selectedKey && body[0]) setSelectedKey(body[0].key);
  };

  useEffect(() => {
    const refresh = async () => {
      try {
        await refreshFlags();
        if (selectedKey) await fetchAudit(selectedKey);
        setLoadError('');
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : 'Could not refresh data');
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [selectedKey]);

  const fetchAudit = async (key: string) => {
    const response = await adminFetch(`/api/admin/flags/${key}/audit`);
    if (!response.ok) throw new Error(`Could not load history (HTTP ${response.status})`);
    setAudit(await response.json());
  };

  const createFlag = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const response = await adminFetch('/api/admin/flags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          key: createKey,
          name: createName,
          description: createDescription,
          environments: { dev: { ...defaultConfig(createKey, 'dev'), enabled: true, percentageRollout: 100 } }
        })
      });
      if (!response.ok) throw new Error(`Could not create switch (HTTP ${response.status})`);
      await refreshFlags();
      setSelectedKey(createKey);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not create switch');
    }
  };

  const saveConfig = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedFlag || !selectedState) return;
    const form = new FormData(e.currentTarget);
    const allowlist = String(form.get('allowlist') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const denylist = String(form.get('denylist') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const percentageRollout = Number(form.get('percentageRollout') ?? 0);
    const config: Config = {
      enabled: form.get('enabled') === 'on',
      killSwitch: form.get('killSwitch') === 'on',
      allowlist,
      denylist,
      attributeRules: updateCountryRules(selectedState.config.attributeRules, String(form.get('countries') ?? '')),
      percentageRollout,
      salt: String(form.get('salt') ?? `${selectedFlag.key}-${selectedEnv}`),
      allowEmails: csv(form.get('allowEmails')),
      denyEmails: csv(form.get('denyEmails')),
      allowEmailDomains: csv(form.get('allowEmailDomains')),
      denyEmailDomains: csv(form.get('denyEmailDomains'))
    };

    try {
      const response = await adminFetch(`/api/admin/flags/${selectedFlag.key}/environments/${selectedEnv}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          reason: 'edited in UI',
          expectedVersion: selectedState.version,
          config
        })
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setSaveError(
          Array.isArray(body.details)
            ? body.details.map((d: { path: string; message: string }) => `${d.path}: ${d.message}`).join('; ')
            : String(body.error ?? 'save failed')
        );
      } else {
        setSaveError('');
      }
      await refreshFlags();
      await fetchAudit(selectedFlag.key);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save changes');
    }
  };

  const runEval = async () => {
    if (!selectedFlag) return;
    const response = await fetch('/api/evaluate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        flagKey: selectedFlag.key,
        environment: selectedEnv,
        context: { userId: evalUser || undefined, email: evalEmail || undefined, attributes: { country: evalCountry } }
      })
    });
    setEvalResult(await response.json());
  };

  const rollback = async (item: Audit) => {
    if (!selectedFlag || !selectedState || rollingBack) return;
    if (!rollbackReason.trim()) {
      setRollbackError('Enter a reason for the rollback.');
      return;
    }
    if (!window.confirm(`Restore ${selectedFlag.key} in ${selectedEnv} to version ${item.version}? This creates a new version.`)) return;
    setRollingBack(true);
    setRollbackError('');
    try {
      const response = await adminFetch(`/api/admin/flags/${selectedFlag.key}/environments/${selectedEnv}/rollback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          reason: rollbackReason,
          expectedVersion: selectedState.version,
          targetVersion: item.version
        })
      });
      if (!response.ok) {
        const body = await response.json();
        setRollbackError(body.error === 'version_conflict'
          ? `The configuration changed (current version ${body.currentVersion}). Review it before retrying.`
          : String(body.error ?? 'Rollback failed'));
      } else {
        setRollbackReason('');
      }
      await refreshFlags();
      await fetchAudit(selectedFlag.key);
    } catch {
      setRollbackError('Could not complete the rollback or refresh the data. Check the connection and reload.');
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <div className="layout">
      <aside>
        <h2>ShipSafe Flags</h2>
        <a href="/demo/index.html">Open checkout demo</a>
        <button type="button" onClick={() => void keycloak.logout()}>Sign out</button>
        <form onSubmit={createFlag}>
          <h3>Create a feature switch</h3>
          <input value={createKey} onChange={(e) => setCreateKey(e.target.value)} placeholder="switch-key" aria-label="Switch key" />
          <input value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="name" aria-label="Switch name" />
          <input value={createDescription} onChange={(e) => setCreateDescription(e.target.value)} placeholder="description" aria-label="Switch description" />
          <button type="submit">Create switch</button>
        </form>
        <h3>Feature switches</h3>
        {flags.map((flag) => (
          <button key={flag.key} className={selectedKey === flag.key ? 'active' : ''} onClick={() => setSelectedKey(flag.key)}>
            {flag.key}
          </button>
        ))}
      </aside>

      <main>
        {loadError && <p role="alert">{loadError}</p>}
        {!selectedFlag && <p>No feature switches yet.</p>}
        {selectedFlag && selectedState && (
          <>
            <h2>{selectedFlag.name}</h2>
            <div className="env-row">
              {(['dev', 'staging', 'prod'] as Env[]).map((env) => (
                <button key={env} className={selectedEnv === env ? 'active' : ''} onClick={() => setSelectedEnv(env)}>
                  {({ dev: 'Development', staging: 'Testing', prod: 'Production' })[env]} v{selectedFlag.environments[env].version}
                </button>
              ))}
            </div>

            <form key={`${selectedFlag.key}-${selectedEnv}-${selectedState.version}`} onSubmit={saveConfig} className="card">
              <label><input name="enabled" type="checkbox" defaultChecked={selectedState.config.enabled} /> Turn on</label>
              <label><input name="killSwitch" type="checkbox" defaultChecked={selectedState.config.killSwitch} /> Turn off for everyone</label>
              <p>Separate multiple entries with commas.</p>
              <label>People allowed (IDs) <input name="allowlist" defaultValue={selectedState.config.allowlist.join(',')} /></label>
              <label>People blocked (IDs) <input name="denylist" defaultValue={selectedState.config.denylist.join(',')} /></label>
              <label>Allowed countries <input name="countries" defaultValue={country?.value} disabled={!country?.editable} /></label>
              {country?.editable
                ? <p>Leave blank for no country rule. Country values are case-sensitive.</p>
                : <p>The existing country rules cannot be edited here. They will be preserved when saving; use the API to change them.</p>}
              {selectedState.config.attributeRules.some((rule) => rule.attribute !== 'country') && (
                <p>Additional attribute rules are preserved when saving and still apply according to rule precedence. Use the API to change them.</p>
              )}
              {selectedState.config.attributeRules.length > 0 && (
                <details><summary>View current attribute rules</summary><pre>{JSON.stringify(selectedState.config.attributeRules, null, 2)}</pre></details>
              )}
              <label>Allowed email addresses <input name="allowEmails" defaultValue={(selectedState.config.allowEmails ?? []).join(',')} /></label>
              <label>Blocked email addresses <input name="denyEmails" defaultValue={(selectedState.config.denyEmails ?? []).join(',')} /></label>
              <label>Allowed email domains <input name="allowEmailDomains" defaultValue={(selectedState.config.allowEmailDomains ?? []).join(',')} /></label>
              <label>Blocked email domains <input name="denyEmailDomains" defaultValue={(selectedState.config.denyEmailDomains ?? []).join(',')} /></label>
              <label>Percent of people included <input name="percentageRollout" type="number" min={0} max={100} defaultValue={selectedState.config.percentageRollout} /></label>
              <label>Assignment key <input name="salt" defaultValue={selectedState.config.salt} /></label>
              <p>Changing this key can change which people are included.</p>
              {saveError && <p role="alert">{saveError}</p>}
              <button type="submit">Save changes</button>
            </form>

            <section className="card">
              <h3>Test this switch</h3>
              <input value={evalUser} onChange={(e) => setEvalUser(e.target.value)} placeholder="Person's ID" aria-label="Person's ID" />
              <input value={evalEmail} onChange={(e) => setEvalEmail(e.target.value)} placeholder="Email address (optional)" aria-label="Email address" />
              <input value={evalCountry} onChange={(e) => setEvalCountry(e.target.value)} placeholder="Country" aria-label="Country" />
              <button onClick={runEval}>Check result</button>
              {evalResult && <pre>{JSON.stringify(evalResult, null, 2)}</pre>}
            </section>

            <section className="card">
              <h3>Change history</h3>
              <label>Reason for rollback <input value={rollbackReason} onChange={(e) => setRollbackReason(e.target.value)} /></label>
              {rollbackError && <p role="alert">{rollbackError}</p>}
              {audit.filter((item) => item.environment === selectedEnv).slice(0, 10).map((item) => (
                <div key={item.id}>
                  <p>{item.environment} v{item.version} by {item.actor} - {item.reason}</p>
                  <details><summary>View configuration</summary><pre>{JSON.stringify(item.afterConfig, null, 2)}</pre></details>
                  {item.version !== selectedState.version && (
                    <button type="button" disabled={rollingBack} onClick={() => rollback(item)}>Restore version {item.version}</button>
                  )}
                </div>
              ))}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

export default App;
