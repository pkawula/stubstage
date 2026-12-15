import { useEffect, useState } from 'react';
import { getLanguage, getStatuses, isDevBuild } from '../../shared/language-browser';
import { useLanguage } from '../../shared/language-react';
import { LANG_KEY } from '../../shared/keys';
import { AUTO, isMachine, languageName, selectable, type LanguageStatus } from '../../shared/text/language';
import { text } from '../../shared/text/text';

/** The language choice: the browser's language, or one of the languages that have a file. Hidden while there is only one to pick. */
export function LanguagePicker() {
  const active = useLanguage();
  const [statuses, setStatuses] = useState<Record<string, LanguageStatus>>({});
  const service = getLanguage();
  const [tags, setTags] = useState<readonly string[]>();
  const [auto, setAuto] = useState<string>();
  const [stored, setStored] = useState<unknown>(AUTO);
  useEffect(() => {
    let alive = true;
    void service.languages().then((t) => alive && setTags(t));
    return () => {
      alive = false;
    };
  }, [service]);
  useEffect(() => {
    let alive = true;
    void getStatuses().then((s) => alive && setStatuses(s));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let alive = true;
    void service.auto().then((a) => alive && setAuto(a));
    return () => {
      alive = false;
    };
  }, [service, tags]);
  useEffect(() => {
    const read = () => void browser.storage.local.get(LANG_KEY).then((r) => setStored(r[LANG_KEY]), () => setStored(AUTO));
    read();
    const on = (changes: Record<string, unknown>, area: string) => area === 'local' && LANG_KEY in changes && read();
    browser.storage.onChanged.addListener(on);
    return () => browser.storage.onChanged.removeListener(on);
  }, []);

  const options = tags ? selectable(tags, isDevBuild) : [];
  if (options.length < 2 || !auto) return null;
  const value = typeof stored === 'string' && options.includes(stored) ? stored : AUTO;
  return (
    <section className="stack">
      <h2 id="language-title">{text.options.language}</h2>
      <select aria-labelledby="language-title" aria-describedby={isMachine(active, statuses) ? 'language-note' : undefined} value={value} onChange={(e) => void browser.storage.local.set({ [LANG_KEY]: e.target.value })}>
        <option value={AUTO}>{text.options.languageAuto({ name: languageName(auto) })}</option>
        {options.map((tag) => (
          <option key={tag} value={tag} lang={tag}>
            {isMachine(tag, statuses) ? text.options.languageMachine({ name: languageName(tag) }) : languageName(tag)}
          </option>
        ))}
      </select>
      {isMachine(active, statuses) && <p id="language-note" className="muted">{text.options.languageMachineNote}</p>}
    </section>
  );
}
