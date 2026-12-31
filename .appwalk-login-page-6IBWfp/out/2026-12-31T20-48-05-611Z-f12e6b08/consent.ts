import type { Page } from 'playwright/test';

const CONSENT_ACCEPT_SELECTORS: readonly string[] = ["#didomi-notice-agree-button","#onetrust-accept-btn-handler","#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll",".qc-cmp2-summary-buttons button[mode=\"primary\"]","#consent_prompt_submit","button[data-testid=\"uc-accept-all-button\"]"];

export async function dismissConsentBanner(page: Page): Promise<void> {
  for (const selector of CONSENT_ACCEPT_SELECTORS) {
    const locator = page.locator(selector).first();
    try {
      if ((await locator.count()) === 0) continue;
      await locator.click({ timeout: 1500 });
      return;
    } catch {
      // Present but not clickable in time — try the next known selector.
    }
  }
}
