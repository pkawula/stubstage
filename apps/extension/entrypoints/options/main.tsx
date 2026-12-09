import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../shared/theme.css';
import { Share } from '../../shared/Share';
import { AiSettings } from './AiSettings';
import { en } from '../../shared/text/en';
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
    } else setError(en.options.removeFailed(g.label, r.error));
    load();
  };
  return (
    <main>
      <h1>{en.options.title}</h1>
      {grants?.length === 0 && <p>{en.options.none}</p>}
      <ul>
        {grants?.map((g) => (
          <li key={g.origin}>
            <span>{g.label} </span>
            <button onClick={() => void remove(g)} aria-label={g.removeLabel}>
              {en.common.remove}
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
      {removed && <p role="status">{en.site.reloadNote}</p>}
      <Share />
      <AiSettings />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Settings />);
