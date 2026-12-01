'use client';

import {useEffect, useState} from 'react';

type InstallEvent = Event & {
  prompt: () => Promise<{outcome: 'accepted' | 'dismissed'}>;
};

export function useAppInstall() {
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [helpVisible, setHelpVisible] = useState(false);
  const [isAppleMobile, setIsAppleMobile] = useState(false);

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)');
    const updateDisplay = () => setInstalled(standalone.matches ||
      (navigator as Navigator & {standalone?: boolean}).standalone === true);
    const capturePrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
      setHelpVisible(false);
    };

    setIsAppleMobile(/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)));
    updateDisplay();
    standalone.addEventListener('change', updateDisplay);
    window.addEventListener('beforeinstallprompt', capturePrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      standalone.removeEventListener('change', updateDisplay);
      window.removeEventListener('beforeinstallprompt', capturePrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  async function install() {
    if (!prompt) {
      setHelpVisible(visible => !visible);
      return;
    }
    setPrompt(null);
    try {
      await prompt.prompt();
    } catch {
      setHelpVisible(true);
    }
  }

  const help = !helpVisible || installed ? '' : isAppleMobile
    ? 'In Safari, tap Share, then Add to Home Screen. Enable Open as Web App if shown.'
    : 'Open your browser menu and look for Install app or Add to Home screen. In desktop Chrome, also check the address bar.';

  return {installed, install, help};
}
