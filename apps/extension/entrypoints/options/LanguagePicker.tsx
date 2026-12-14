import { useEffect, useState } from 'react';
import { getLanguage, isDevBuild } from '../../shared/language-browser';
import { useLanguage } from '../../shared/language-react';
import { LANG_KEY } from '../../shared/keys';
import { AUTO, languageName, selectable } from '../../shared/text/language';
import { text } from '../../shared/text/text';

/** The language choice: the browser's language, or one of the languages that have a file. Hidden while there is only one to pick. */
export function LanguagePicker() {
  useLanguage();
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
      <select aria-labelledby="language-title" value={value} onChange={(e) => void browser.storage.local.set({ [LANG_KEY]: e.target.value })}>
        <option value={AUTO}>{text.options.languageAuto({ name: languageName(auto) })}</option>
        {options.map((tag) => (
          <option key={tag} value={tag} lang={tag}>
            {languageName(tag)}
          </option>
        ))}
      </select>
    </section>
  );
}
