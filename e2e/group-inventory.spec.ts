import { devices, expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Phone-sized run of photograph → review → save against the in-memory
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

/** Names the object color filling a picture, as actually rendered; "mixed" if two objects show */
async function shownColor(target: Locator): Promise<string> {
  await expect(target.locator('img').first()).toHaveCSS('opacity', '1');
  const png = (await target.screenshot()).toString('base64');
  const share = await target.page().evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const found = { blue: 0, yellow: 0 };
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      if (b > r + 60) found.blue += 1;
      else if (r > 180 && g > 130 && b < 80) found.yellow += 1;
    }
    const total = pixels.length / 4;
    return { blue: found.blue / total, yellow: found.yellow / total };
  }, png);
  if (share.blue > 0.02 && share.yellow > 0.02) return 'mixed';
  return share.blue > 0.3 ? 'blue' : share.yellow > 0.3 ? 'yellow' : JSON.stringify(share);
}

test('inventories several things from two photos on a phone', async ({ page, request }) => {
  await page.goto('/');
  const photos = [await drawScene(page, false), await drawScene(page, true)];
  const before = await (await request.get('/api/items')).json();

  // Anything wider than the phone pushes every dialog off-screen
  const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await pageOverflow()).toBe(0);

  // Photograph
  await page.getByTestId('button-add').click();
  await page.getByTestId('input-add-files').setInputFiles(
    photos.map((buffer, i) => ({ name: `angle-${i + 1}.jpg`, mimeType: 'image/jpeg', buffer }))
  );
  await page.getByTestId('input-location').fill('Garage');
  await page.getByTestId('input-container').fill('Blue bin');
  await expect(page.getByAltText(/^View/)).toHaveCount(2);
  await page.screenshot({ path: 'test-results/group-1-photograph.png' });
  await page.getByTestId('button-save-identify').click();

  // Review
  await expect(page.getByTestId('proposal-p4')).toBeVisible();
  await expect(page.getByTestId('concerns-p4')).toContainText('Only partly visible');
  await page.screenshot({ path: 'test-results/group-2-review.png' });
  expect(await (await request.get('/api/items')).json()).toHaveLength(before.length);

  // Each picture shows its own object, and no neighbour
  expect(await shownColor(page.getByTestId('button-picture-p1'))).toBe('yellow');
  expect(await shownColor(page.getByTestId('button-picture-p2'))).toBe('blue');
  expect(await shownColor(page.getByTestId('button-picture-p3'))).toBe('blue');
  await page.getByTestId('button-picture-p2').click();
  expect(await shownColor(page.getByTestId('button-angle-p2-2'))).toBe('blue');
  await page.getByTestId('picture-editor-p2').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/group-3-picture.png' });

  // An unfinished list survives closing and a reload
  await page.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  const saved = page.locator('button[data-testid^="collection-"]').first();
  await expect(saved).toContainText('Items to review');
  await saved.click();
  await page.getByTestId('button-identify-collection').click();
  await page.getByTestId('input-name-p1').fill('Workshop drill');
  await page.getByText('Contents and details').first().click();
  await page.getByTestId('part-p1-charger').click();
  await page.getByTestId('button-exclude-p4').click();

  // Nothing may overflow sideways on a phone
  const dialog = page.getByTestId('dialog-group-inventory');
  // (a cropped photo is larger than its frame by design, and the frame clips it)
  expect(await dialog.evaluate((el) => Array.from(el.querySelectorAll('*:not(img)'))
    .filter((x) => x.getBoundingClientRect().right > window.innerWidth + 1).map((x) => x.outerHTML.slice(0, 120)))).toEqual([]);

  // Save
  await expect(page.getByTestId('button-group-save')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('button-group-save').click();
  await expect(page.getByTestId('text-group-saved')).toHaveText('Saved to Garage › Blue bin.');
  await page.screenshot({ path: 'test-results/group-4-saved.png' });
  await page.getByTestId('button-group-done').click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Close' }).click();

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
  await expect(card.getByTestId(`button-confirm-${drill.id}`)).toHaveCount(0);
  // Clear of the sticky header, whose button is blue
  await card.getByTestId(`img-item-${drill.id}`).locator('..').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  expect(await shownColor(card.getByTestId(`img-item-${drill.id}`).locator('..'))).toBe('yellow');
  await card.getByTestId(`button-toggle-ai-details-${drill.id}`).click();
  await expect(card.getByTestId(`group-evidence-${drill.id}`)).toContainText('AI saw with it: charger, spare battery');
  await card.screenshot({ path: 'test-results/group-5-card.png' });

  for (const item of created) await request.delete(`/api/items/${item.id}`);
});

test('saves a four-photo collection, finds it, looks through it, and identifies items later', async ({ page, request }) => {
  await page.goto('/');
  const photos = [];
  for (const mirrored of [false, true, false, true]) photos.push(await drawScene(page, mirrored));
  const itemsBefore = (await (await request.get('/api/items')).json()).length;
  const unsorted = async () => (await (await request.get('/api/photos?unassigned=true')).json()).length;
  const unsortedBefore = await unsorted();
  let aiRequests = 0;
  let uploads = 0;
  page.on('request', (sent) => {
    if (sent.url().endsWith('/group-proposal')) aiRequests += 1;
    if (sent.method() === 'POST' && /\/(collections|batches)$/.test(sent.url())) uploads += 1;
  });

  const save = async (files: Buffer[], fields: Record<string, string>) => {
    await page.getByTestId('button-add').click();
    if (fields.description) await page.getByTestId('button-show-description').click();
    await page.getByTestId('input-add-files').setInputFiles(files.map((buffer, i) => ({ name: `view-${i + 1}.jpg`, mimeType: 'image/jpeg', buffer })));
    for (const [key, value] of Object.entries(fields)) await page.getByTestId(`input-${key}`).fill(value);
    await expect(page.getByTestId('button-save-collection')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: 'test-results/collection-1-capture.png' });
    await page.getByTestId('button-save-collection').click();
    await expect(page.getByTestId('dialog-add')).toBeHidden();
  };
  await save(photos, { location: 'Lake Street / Living room / Bookcase / Shelf 1', description: 'Travel books', container: 'BIN-014' });
  await save(photos.slice(0, 1), { location: 'Lake Street / Garage / Shelf 10', description: 'Paint' });

  const cards = page.locator('button[data-testid^="collection-"]');
  await expect(cards.filter({ hasText: 'Lake Street' })).toHaveCount(2);
  expect(aiRequests).toBe(0);
  expect((await (await request.get('/api/items')).json()).length).toBe(itemsBefore);
  expect(await unsorted()).toBe(unsortedBefore);
  // The saved message clears by itself, and card photos line up
  await expect(page.getByText('Collection saved', { exact: true })).toHaveCount(0, { timeout: 4000 });
  const tops = await cards.locator('img').evaluateAll((images) => images.map((image) => Math.round(image.getBoundingClientRect().top)));
  expect(tops[0]).toBe(tops[1]);
  await page.getByTestId('section-collections').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/collection-2-list.png' });

  // Find by location, container, and place
  const search = page.getByTestId('input-search-collections');
  for (const [query, count] of [['shelf 1', 1], ['bin14', 0], ['bin-014', 1], ['travel', 1], ['lake street', 2], ['attic', 0]] as const) {
    await search.fill(query);
    await expect(cards, query).toHaveCount(count);
  }
  await search.fill('');
  await page.getByTestId('select-collection-place').selectOption('Lake Street / Living room');
  await expect(cards).toHaveCount(1);

  // Look through every view
  await cards.first().click();
  const position = page.getByTestId('text-gallery-position');
  const gallery = page.getByTestId('collection-gallery');
  await expect(position).toHaveText('1 of 4');
  for (const n of [2, 3, 4]) {
    await page.getByTestId('button-next-view').click();
    await expect(position).toHaveText(`${n} of 4`);
    await expect(page.getByAltText(`View ${n} of 4`)).toBeInViewport({ ratio: 0.9 });
  }
  await expect(page.getByTestId('button-next-view')).toBeHidden();
  // A swipe is a sideways scroll that settles on one photo
  await gallery.evaluate((el) => el.scrollBy({ left: -el.clientWidth * 0.8 }));
  await expect(position).toHaveText('3 of 4');
  await expect.poll(() => gallery.evaluate((el) => el.scrollLeft / el.clientWidth)).toBeCloseTo(2, 1);
  await page.screenshot({ path: 'test-results/collection-3-gallery.png' });

  // Identify later, from the same photos
  const uploadsBefore = uploads;
  await page.getByTestId('button-identify-collection').click();
  await expect(page.getByTestId('proposal-p4')).toBeVisible();
  await page.getByTestId('input-name-p1').fill('My drill');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('button-identify-collection')).toHaveText('Continue reviewing items');
  await page.getByTestId('button-identify-collection').click();
  await expect(page.getByTestId('input-name-p1')).toHaveValue('My drill');
  await page.getByTestId('button-group-save').click();
  await page.getByTestId('button-group-done').click();
  await expect(page.getByTestId('collection-items')).toContainText('My drill');
  await expect(page.getByTestId('button-identify-collection')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/collection-4-identified.png' });
  expect(aiRequests).toBe(1);
  expect(uploads).toBe(uploadsBefore);
  await page.getByRole('button', { name: 'Close' }).click();
  // The page is usable again after the dialogs close
  await search.fill('garage');
  await expect(page.getByTestId('dialog-collection')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  const created = (await (await request.get('/api/items')).json()).filter((item: { identification?: { group?: unknown } }) => item.identification?.group);
  expect(created).toHaveLength(4);
  for (const item of created) await request.delete(`/api/items/${item.id}`);
});

test('suggests known places, edits a collection, and adds one item from two views', async ({ page, request }) => {
  await page.goto('/');
  const photo = { name: 'view.jpg', mimeType: 'image/jpeg', buffer: await drawScene(page, false) };
  const saved = await (await request.post('/api/collections', { multipart: { photos: photo, location: 'Elm House / Attic / Shelf 1', container: 'TRUNK-007' } })).json();
  await page.reload();
  const before = (await (await request.get('/api/items')).json()).length;

  // One Add button, and a known container brings its place with it
  await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeVisible();
  await page.getByTestId('button-add').click();
  await page.getByTestId('input-add-files').setInputFiles([photo]);
  await page.getByTestId('input-container').fill('trunk');
  await page.screenshot({ path: 'test-results/add-1-suggest.png' });
  await page.getByTestId('suggestions-container').getByText('TRUNK-007').tap();
  await expect(page.getByTestId('input-location')).toHaveValue('Elm House / Attic / Shelf 1');
  await expect(page.getByTestId('button-save-identify')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'test-results/add-2-space.png' });

  // The same photo can become an item instead
  await page.getByTestId('kind-item').click();
  await page.getByTestId('input-add-files').setInputFiles([{ ...photo, name: 'label.jpg' }]);
  await page.screenshot({ path: 'test-results/add-3-item.png' });
  await page.getByTestId('button-save-item').click();
  await expect(page.getByTestId('dialog-add')).toBeHidden();
  const items = await (await request.get('/api/items')).json();
  expect(items).toHaveLength(before + 1);
  const item = items.find((entry: { location: string }) => entry.location === 'Elm House / Attic / Shelf 1 › TRUNK-007');
  expect(item.imageUrls).toHaveLength(2);
  // Single-item identification and valuation still work
  await page.getByTestId(`button-estimate-${item.id}`).click();
  await expect.poll(async () => (await (await request.get(`/api/items/${item.id}`)).json()).valuation?.status).toBe('estimated');

  // Browsing uses the small copy, looking closely uses the original
  const card = page.getByTestId(`collection-${saved.id}`);
  const small = await request.get(`${saved.photos[0].objectPath}?size=small`);
  expect(small.headers()['content-type']).toContain('image/webp');
  expect((await (await request.get(saved.photos[0].objectPath)).body()).equals(photo.buffer)).toBe(true);
  await expect(card.locator('img')).toHaveAttribute('src', /size=small$/);
  expect(await card.locator('img').evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth))).toBeGreaterThan(100);

  // Edit
  await card.click();
  await page.getByTestId('button-edit-collection').click();
  await page.getByTestId('input-location').fill('Elm House / Basement');
  await page.getByTestId('input-location').blur();
  await page.screenshot({ path: 'test-results/add-4-edit.png' });
  await page.getByTestId('button-save-details').click();
  await expect(page.getByTestId('dialog-collection')).toContainText('Elm House / Basement');
  await expect(page.getByAltText('View 1 of 1')).toHaveAttribute('src', saved.photos[0].objectPath);
  await expect(page.getByTestId('button-identify-collection')).toBeVisible();
  const [edited] = (await (await request.get('/api/collections')).json()).filter((entry: { id: string }) => entry.id === saved.id);
  expect(edited).toEqual({ ...saved, location: 'Elm House / Basement' });
  await request.delete(`/api/items/${item.id}`);
});
