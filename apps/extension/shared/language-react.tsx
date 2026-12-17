import { useSyncExternalStore, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { getLanguage } from './language-browser';

/** The active language tag. A component that reads text in a place React may skip (`memo`) calls this to draw again when the language changes. */
export function useLanguage(): string {
  const language = getLanguage();
  return useSyncExternalStore(language.subscribe, () => language.language);
}

function Live({ app: App }: { app: ComponentType }) {
  useLanguage();
  return <App />;
}

/** Loads the language, then draws `App` into `#root`. It draws again, in place, whenever the language changes (no reload). */
export function mount(App: ComponentType): void {
  void getLanguage()
    .start()
    .then(() => createRoot(document.getElementById('root')!).render(<Live app={App} />));
}
