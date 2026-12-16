import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { NEW_CHAT_PATH, messagesView, selectMockEndpoint, sendMessage } from './helpers';

const ENDPOINT = { label: 'Mock Provider C', model: 'mock-model-c' };
const SERVER_TITLE = 'E2E Memory';

const card = (page: Page) => page.getByTestId('mcp-question');
const modelRead = (page: Page, text: string) =>
  expect(messagesView(page).getByText(`E2E model read: ${text}`)).toBeVisible({ timeout: 30000 });

/** Starts a chat whose model calls the tool that asks, and waits for its card. */
async function ask(page: Page, kind: 'form' | 'link' | 'connect') {
  await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
  await selectMockEndpoint(page, ENDPOINT);
  await page.getByRole('button', { name: 'Attach and tools' }).click();
  const server = page
    .getByRole('dialog', { name: 'Attach and tools' })
    .getByRole('button', { name: new RegExp(`^${SERVER_TITLE}\\b`) });
  /** The selection is kept, so a second chat of one test finds it on. */
  if ((await server.getAttribute('aria-pressed')) !== 'true') {
    await server.click();
  }
  await expect(server).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await sendMessage(page, `E2E_MCP_QUESTION:${kind}-${Date.now()}`);
  await expect(card(page)).toBeVisible({ timeout: 20000 });
}

test.describe('a question of an MCP tool', () => {
  test.describe.configure({ timeout: 120000 });

  /** With two processes (`E2E_REPLICAS=2`), the first runs the answer and waits. The list of
   *  questions and the person's answer then go to the SECOND, as a load balancer may do. */
  test.beforeEach(async ({ page, baseURL }) => {
    if (process.env.E2E_REPLICAS !== '2') {
      return;
    }
    await page.route(/\/api\/(mcp\/questions\/|agents\/chat\/active$)/, async (route) => {
      const url = new URL(route.request().url());
      url.port = String(Number(new URL(baseURL!).port) + 2);
      await route.fulfill({ response: await route.fetch({ url: url.href }) });
    });
  });

  test('shows the form, again after a reload, and the answer reaches the tool', async ({
    page,
  }) => {
    await ask(page, 'form');
    await expect(card(page)).toContainText('ask_person');
    await expect(card(page).locator('strong')).toHaveText('bob@example.com');

    await expect(page).toHaveURL(/\/c\/(?!new)/, { timeout: 15000 });
    await page.reload();
    await expect(card(page)).toBeVisible({ timeout: 20000 });

    await card(page).getByRole('button', { name: 'Send answer' }).click();
    await expect(card(page).getByRole('alert')).toHaveText('This field is required.');
    await card(page).getByText('Allow once').click();
    await card(page).getByLabel('Note').fill('for the team');
    await card(page).getByLabel('Note').press('Enter');

    await expect(card(page)).toHaveCount(0);
    await modelRead(page, 'E2E question answered: accept ALLOW_ONCE,for the team');
  });

  test('takes a decline and a close to the tool', async ({ page }) => {
    for (const [button, action] of [
      ['Decline', 'decline'],
      ['Close', 'cancel'],
    ]) {
      await ask(page, 'form');
      await card(page).getByRole('button', { name: button, exact: true }).click();
      await expect(card(page)).toHaveCount(0);
      await modelRead(page, `E2E question answered: ${action}`);
    }
  });

  test('opens a link in a new tab and goes on after it', async ({ page, context }) => {
    await context.route('https://mail.example.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'the page' }),
    );
    for (const [kind, text] of [
      ['link', 'E2E question answered: accept'],
      ['connect', 'E2E question: connected'],
    ] as const) {
      await ask(page, kind);
      await expect(card(page)).toContainText('Opens mail.example.com');
      const [opened] = await Promise.all([
        context.waitForEvent('page'),
        card(page).getByRole('link', { name: 'Open page' }).click(),
      ]);
      await expect(opened.getByText('the page')).toBeVisible();
      await opened.close();
      await card(page).getByRole('button', { name: 'I am done' }).click();
      await expect(card(page)).toHaveCount(0);
      await modelRead(page, text);
    }
  });

  test('goes away when the person stops the answer', async ({ page }) => {
    await ask(page, 'form');
    await page.getByTestId('stop-generation-button').or(page.getByLabel('Stop generating')).click();
    await expect(card(page)).toHaveCount(0, { timeout: 15000 });
  });
});
