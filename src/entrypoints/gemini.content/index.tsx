import { defineContentScript } from 'wxt/utils/define-content-script';
import { boot } from '@/app/lifecycle';

export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_start',
  allFrames: false,
  main(ctx) {
    void boot(ctx);
  },
});
