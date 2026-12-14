import { useCallback, useEffect, useState } from 'react';
import '../../shared/theme.css';
import { mount } from '../../shared/language-react';
import { Share } from '../../shared/Share';
import { LanguagePicker } from './LanguagePicker';
import { text } from '../../shared/text/text';
import { listGrants, removeSite, watchGrants, type Grant, type SiteApi } from '../../shared/site';

const api = browser as unknown as SiteApi;

/** Plain working list of what Chrome has granted, until issue #14 restyles it. */
function Settings() {
  const [grants, setGrants] = useState<Grant[]>();
  const [error, setError] = useState<string>();
  const [removed, setRemoved] = useState(false);
  const load = useCallback(() => void listGrants(api).then(setGrants, (e: unknown) => setError(String(e))), []);
  useEffect(() => {
    load();
    return watchGrants(browser.permissions, load);
  }, [load]);
  const remove = async (g: Grant) => {
    const r = await removeSite(api, g.origin);
    if (r.ok) {
      setError(undefined);
      setRemoved(true);
    } else setError(text.options.removeFailed({ label: g.label, error: r.error }));
    load();
  };
  return (
    <main>
      <h1>{text.options.title}</h1>
      <LanguagePicker />
      {grants?.length === 0 && <p>{text.options.none}</p>}
      <ul>
        {grants?.map((g) => (
          <li key={g.origin}>
            <span>{g.label} </span>
            <button onClick={() => void remove(g)} aria-label={g.removeLabel}>
              {text.common.remove}
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
      {removed && <p role="status">{text.site.reloadNote}</p>}
      <Share />
    </main>
  );
}

mount(Settings);
