import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  attachmentName,
  attachmentText,
  canSend,
  FEATURES,
  FEEDBACK_TYPES,
  feedbackLinks,
  GITHUB_ISSUES_ENABLED,
  MAX_TOPIC,
  mockAttachment,
  sendTargets,
  type Feature,
  type FeedbackType,
  type MockFile,
} from '@stubstage/core/format';
import { environmentOf, featureName, feedbackWords, logPart, type LogPart } from '../../shared/feedback-view';
import { useLanguage } from '../../shared/language-react';
import { text as ui } from '../../shared/text/text';

const t = ui.feedback;
// The test build can show the GitHub button before the repository is public (`?github`), so its link can be tested.
const githubOn = GITHUB_ISSUES_ENABLED || (import.meta.env.MODE === 'e2e' && new URLSearchParams(location.search).has('github'));

/** A picked part: its read-only preview and a Remove control. */
function Part({ label, part, text, children, onRemove }: { label: string; part: string; text: string; children?: ReactNode; onRemove(): void }) {
  const id = useId();
  return (
    <div className="fb-part">
      <label htmlFor={id} className="fb-part-label">
        {label}
      </label>
      {children}
      <textarea id={id} className="box fb-preview" readOnly rows={8} value={text} />
      <button className="secondary small" aria-label={t.removePart({ part })} onClick={onRemove}>
        {ui.common.remove}
      </button>
    </div>
  );
}

interface Props {
  start: FeedbackType;
  /** Goes up each time the bug button is pressed while the form is open: the type becomes Bug report. */
  bugAsks: number;
  file: MockFile | undefined;
  tabId: number | undefined;
  onClose(): void;
}

/** Feedback, feature request or bug report (#59): prefills a GitHub issue or an email the user sends; nothing is sent from here. */
export function Feedback({ start, bugAsks, file, tabId, onClose }: Props) {
  const [type, setType] = useState<FeedbackType>(start);
  const [bugAsksSeen, setBugAsksSeen] = useState(bugAsks);
  if (bugAsks !== bugAsksSeen) {
    setBugAsksSeen(bugAsks);
    setType('bug');
  }
  const [topic, setTopic] = useState('');
  const [message, setMessage] = useState('');
  const [feature, setFeature] = useState<Feature | ''>('');
  const [steps, setSteps] = useState('');
  const [mockId, setMockId] = useState('');
  const [show, setShow] = useState(false);
  const [withLog, setWithLog] = useState(false);
  const [withEnv, setWithEnv] = useState(false);
  const [log, setLog] = useState<LogPart>({ available: false, entries: [] });
  const heading = useRef<HTMLHeadingElement>(null);
  const reason = useId();
  const noLog = useId();
  const base = useId();
  const ids = { type: `${base}type`, feature: `${base}feature`, mock: `${base}mock` };
  const bug = type === 'bug';
  // The issue text is in the active language: it is made again when the language changes.
  const language = useLanguage();

  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    let live = true;
    void logPart(browser.storage.session, tabId).then((p) => {
      if (live) setLog(p);
    });
    return () => {
      live = false;
    };
  }, [tabId]);

  const environment = useMemo(() => (void language, environmentOf(browser.runtime.getManifest().version, navigator.userAgent)), [language]);
  const mocks = file?.mocks ?? [];
  // Mock and log are for bug reports only; a part of a mock that no longer exists is not attached.
  const mockText = bug && mockId && file ? mockAttachment(file, mockId, show) : undefined;
  const logEntries = bug && withLog && log.available ? log.entries : undefined;

  const ok = canSend(message);
  const links = useMemo(
    () => (
      void language,
      feedbackLinks(
        { type, topic, message, ...(bug && feature ? { feature: featureName(feature) } : {}), ...(bug ? { steps } : {}), ...(withEnv ? { environment } : {}) },
        feedbackWords(),
      )
    ),
    [type, topic, message, bug, feature, steps, withEnv, environment, language],
  );
  const attachment = useMemo(
    () =>
      attachmentText(
        { ...(mockText !== undefined ? { mock: mockText } : {}), ...(logEntries ? { log: logEntries } : {}), ...(withEnv ? { environment } : {}) },
        ok && links.cut ? { message: message.trim(), ...(bug ? { steps: steps.trim() } : {}) } : undefined,
      ),
    [mockText, logEntries, withEnv, environment, ok, links.cut, message, bug, steps],
  );
  // A plain link to a blob address (no `downloads` permission), revoked when the file changes.
  const download = useMemo(() => (attachment === undefined ? undefined : { href: URL.createObjectURL(new Blob([attachment], { type: 'application/json' })), name: attachmentName(new Date()) }), [attachment]);
  useEffect(() => () => void (download && URL.revokeObjectURL(download.href)), [download]);

  const changeType = (next: FeedbackType) => {
    setType(next);
    if (next !== 'bug') {
      setMockId('');
      setWithLog(false);
      setShow(false);
    }
  };
  const open = (url: string, target: '_blank' | '_self') => void window.open(url, target, target === '_blank' ? 'noopener' : undefined);

  return (
    <section className="feedback stack" aria-labelledby="fb-title">
      <button className="link back" onClick={onClose}>
        {ui.ai.back}
      </button>
      <h2 id="fb-title" ref={heading} tabIndex={-1}>
        {t.title}
      </h2>
      <p className="muted">{t.privacy}</p>
      <div className="field">
        <label htmlFor={ids.type}>{t.type}</label>
        <select id={ids.type} value={type} onChange={(e) => changeType(e.currentTarget.value as FeedbackType)}>
          {FEEDBACK_TYPES.map((x) => (
            <option key={x} value={x}>
              {t.types[x]}
            </option>
          ))}
        </select>
      </div>
      <label className="field">
        {t.topic}
        <input type="text" value={topic} maxLength={MAX_TOPIC} onChange={(e) => setTopic(e.currentTarget.value)} />
      </label>
      {bug && (
        <div className="field">
          <label htmlFor={ids.feature}>{t.feature}</label>
          <select id={ids.feature} value={feature} onChange={(e) => setFeature(e.currentTarget.value as Feature | '')}>
            <option value="">{t.chooseFeature}</option>
            {FEATURES.map((f) => (
              <option key={f} value={f}>
                {featureName(f)}
              </option>
            ))}
          </select>
        </div>
      )}
      <label className="field">
        {ui.stream.message}
        <textarea className="box" rows={6} required value={message} aria-describedby={ok ? undefined : reason} onChange={(e) => setMessage(e.currentTarget.value)} />
      </label>
      {bug && (
        <label className="field">
          {t.steps}
          <textarea className="box" rows={4} value={steps} onChange={(e) => setSteps(e.currentTarget.value)} />
        </label>
      )}

      <fieldset className="sub">
        <legend>{t.attach}</legend>
        <p className="muted hint">{t.attachNote}</p>
        {bug &&
          (mockText !== undefined ? (
            <Part label={t.mockPreview} part={t.partMock} text={mockText} onRemove={() => (setMockId(''), setShow(false))}>
              <p className="muted hint">{t.mockHiddenNote}</p>
              <label className="check">
                <input type="checkbox" checked={show} onChange={(e) => setShow(e.currentTarget.checked)} />
                {t.showHidden}
              </label>
            </Part>
          ) : (
            <div className="field">
              <label htmlFor={ids.mock}>{t.mock}</label>
              <select id={ids.mock} value="" disabled={mocks.length === 0} onChange={(e) => setMockId(e.currentTarget.value)}>
                <option value="">{mocks.length === 0 ? t.noMocks : t.pickMock}</option>
                {mocks.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          ))}
        {bug &&
          (logEntries ? (
            <Part label={t.logPreview} part={t.partLog} text={JSON.stringify(logEntries, null, 2)} onRemove={() => setWithLog(false)} />
          ) : (
            <div className="group">
              <label className="check">
                <input type="checkbox" checked={false} disabled={!log.available} aria-describedby={log.available ? undefined : noLog} onChange={(e) => setWithLog(e.currentTarget.checked)} />
                {t.log({ n: log.entries.length })}
              </label>
              {!log.available && (
                <p id={noLog} className="muted hint">
                  {t.noLog}
                </p>
              )}
            </div>
          ))}
        {withEnv ? (
          <Part label={t.environmentPreview} part={t.partEnvironment} text={JSON.stringify(environment, null, 2)} onRemove={() => setWithEnv(false)} />
        ) : (
          <label className="check">
            <input type="checkbox" checked={false} onChange={(e) => setWithEnv(e.currentTarget.checked)} />
            {t.environment}
          </label>
        )}
      </fieldset>

      {download && (
        <div className="group">
          <a href={download.href} download={download.name}>
            {t.download}
          </a>
          <p className="muted hint">{t.attachFile}</p>
        </div>
      )}
      {!ok && (
        <p id={reason} className="muted">
          {t.needMessage}
        </p>
      )}
      <div className="row">
        {sendTargets(githubOn).map((target) =>
          target === 'github' ? (
            <button key={target} disabled={!ok} aria-describedby={ok ? undefined : reason} onClick={() => open(links.github, '_blank')}>
              {t.github}
            </button>
          ) : (
            <button key={target} className={githubOn ? 'secondary' : undefined} disabled={!ok} aria-describedby={ok ? undefined : reason} onClick={() => open(links.email, '_self')}>
              {t.email}
            </button>
          ),
        )}
        <button className="secondary" onClick={onClose}>
          {ui.common.cancel}
        </button>
      </div>
    </section>
  );
}
