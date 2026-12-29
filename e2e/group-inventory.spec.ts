import { devices, expect, test, type Page } from '@playwright/test';

/**
 * Phone-sized run of photograph → review → confirm against the in-memory
 * services (E2E_FAKE_SERVICES), whose mock answer has a kit, two similar mugs,
 * and a partly visible cord. No database and no AI.
 */
test.skip(!process.env.CI, 'Needs the in-memory server: CI=true pnpm e2e');

const { defaultBrowserType: _browser, ...phone } = devices['iPhone 13'];
test.use(phone);

/** A simple drawn scene, seen from two sides */
async function drawScene(page: Page, mirrored: boolean): Promise<Buffer> {
  const url = await page.evaluate((flip) => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#d6cfc4';
    g.fillRect(0, 0, 800, 600);
    if (flip) {
      g.translate(800, 0);
      g.scale(-1, 1);
    }
    g.fillStyle = '#e0b100';
    g.fillRect(320, 220, 180, 70);
    g.fillRect(420, 280, 50, 130);
    g.fillStyle = '#2f5fa8';
    g.fillRect(110, 280, 110, 130);
    if (!flip) g.fillRect(600, 280, 110, 130);
    return canvas.toDataURL('image/jpeg', 0.8);
  }, mirrored);
  return Buffer.from(url.split(',')[1], 'base64');
}

test('inventories several things from two photos on a phone', async ({ page, request }) => {
  await page.goto('/');
  const photos = [await drawScene(page, false), await drawScene(page, true)];
  const before = await (await request.get('/api/items')).json();

  // Anything wider than the phone pushes every dialog off-screen
  const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await pageOverflow()).toBe(0);

  // Photograph
  await page.getByTestId('button-group-inventory').click();
  await page.getByTestId('input-group-files').setInputFiles(
    photos.map((buffer, i) => ({ name: `angle-${i + 1}.jpg`, mimeType: 'image/jpeg', buffer }))
  );
  await page.getByTestId('input-group-location').fill('Garage');
  await page.getByTestId('input-group-container').fill('Blue bin');
  await expect(page.getByAltText(/Angle/)).toHaveCount(2);
  await page.screenshot({ path: 'test-results/group-1-photograph.png' });
  await page.getByTestId('button-find-items').click();

  // Review
  await expect(page.getByTestId('proposal-p4')).toBeVisible();
  await expect(page.getByTestId('concerns-p4')).toContainText('Only partly visible');
  await page.screenshot({ path: 'test-results/group-2-review.png' });
  expect(await (await request.get('/api/items')).json()).toHaveLength(before.length);

  // An unfinished list survives a reload
  await page.reload();
  await page.getByTestId('button-group-inventory').click();
  await page.getByTestId('input-name-p1').fill('Workshop drill');
  await page.getByTestId('part-p1-charger').click();
  await page.getByTestId('button-exclude-p4').click();

  // Nothing may overflow sideways on a phone
  const dialog = page.getByTestId('dialog-group-inventory');
  expect(await dialog.evaluate((el) => Array.from(el.querySelectorAll('*')).every((x) => x.getBoundingClientRect().right <= window.innerWidth + 1))).toBe(true);

  // Confirm
  await page.getByTestId('button-review-done').click();
  await expect(page.getByTestId('summary-group')).toContainText('Contents: charger');
  await page.screenshot({ path: 'test-results/group-3-confirm.png' });
  await page.getByTestId('button-group-save').dblclick();
  await expect(dialog).toBeHidden();

  const created = (await (await request.get('/api/items')).json()).filter(
    (item: { identification?: { group?: unknown } }) => item.identification?.group
  );
  expect(created.map((item: { name: string }) => item.name).sort()).toEqual(['Blue mug', 'Blue mug', 'Workshop drill']);
  const drill = created.find((item: { name: string }) => item.name === 'Workshop drill');
  expect(drill).toMatchObject({ location: 'Garage › Blue bin', notes: 'Contents: charger' });
  expect(drill.imageUrls).toHaveLength(2);

  expect(await pageOverflow()).toBe(0);

  const card = page.getByTestId(`card-item-${drill.id}`);
  await expect(card.getByTestId(`text-from-group-${drill.id}`)).toBeVisible();
  await expect(card.getByTestId(`button-estimate-${drill.id}`)).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await card.getByTestId(`button-toggle-ai-details-${drill.id}`).click();
  await expect(card.getByTestId(`group-evidence-${drill.id}`)).toContainText('AI saw with it: charger, spare battery');
  await card.screenshot({ path: 'test-results/group-4-card.png' });

  for (const item of created) await request.delete(`/api/items/${item.id}`);
});
