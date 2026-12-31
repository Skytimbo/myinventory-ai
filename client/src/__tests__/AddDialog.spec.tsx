import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { AddDialog } from '@/components/AddDialog';
import { queryClient } from '@/lib/queryClient';

const KNOWN = {
  locations: ['Lake Street / Garage', 'Lake Street / Attic'],
  containers: [{ id: 'BIN-014', location: 'Lake Street / Attic' }, { id: 'BIN-020', location: 'Lake Street / Garage' }, { id: 'Tray', location: null }],
};
const COLLECT = 'POST /api/collections';
const ITEM = 'POST /api/items';
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });

function mockFetch(handlers: Record<string, () => Response> = {}) {
  const calls: Array<{ key: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, body: init?.body });
    if (key === 'GET /api/places') return json(KNOWN)();
    return handlers[key]?.() ?? new Response('[]', { status: 200 });
  }));
  return calls;
}
const props = { onOpenChange: vi.fn(), onIdentify: vi.fn(), onSortLater: vi.fn() };
const open = () => render(<QueryClientProvider client={queryClient}><AddDialog open {...props} /></QueryClientProvider>);
const image = (name: string, type = 'image/jpeg', megabytes = 0) => {
  const file = new File(['x'], name, { type });
  if (megabytes) Object.defineProperty(file, 'size', { value: megabytes * 1024 * 1024 });
  return file;
};
const pick = (files: File[]) => fireEvent.change(screen.getByTestId('input-add-files'), { target: { files } });
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const posts = (calls: Array<{ key: string }>) => calls.filter((call) => call.key.startsWith('POST')).map((call) => call.key);

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  Object.values(props).forEach((mock) => mock.mockClear());
  URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('adding a space', () => {
  it('is the default, and saves with one request and no AI', async () => {
    const calls = mockFetch({ [COLLECT]: json({ id: 'c1', location: 'Garage', container: null }, 201) });
    open();
    expect(screen.getByTestId('kind-space')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('button-save-collection')).toBeDisabled();
    expect(screen.queryByTestId('button-save-identify')).toBeNull();
    pick([1, 2, 3, 4].map((n) => image(`${n}.jpg`)));
    expect(screen.getByTestId('button-save-collection')).toHaveTextContent('Add a location to save');
    type('input-location', ' Garage ');
    fireEvent.click(screen.getByTestId('button-show-description'));
    type('input-description', 'Paint');
    fireEvent.click(screen.getByTestId('button-save-collection'));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));

    expect(posts(calls)).toEqual([COLLECT]);
    const form = calls.find((call) => call.key === COLLECT)!.body as FormData;
    expect((form.getAll('photos') as File[]).map((file) => file.name)).toEqual(['1.jpg', '2.jpg', '3.jpg', '4.jpg']);
    expect([form.get('location'), form.get('description'), form.get('container')]).toEqual(['Garage', 'Paint', null]);
    expect(props.onIdentify).not.toHaveBeenCalled();
  });

  it('hands over to identification only when asked, after saving', async () => {
    const calls = mockFetch({ [COLLECT]: json({ id: 'c1', location: 'Garage', container: null }, 201) });
    open();
    pick([image('1.jpg')]);
    type('input-location', 'Garage');
    fireEvent.click(screen.getByTestId('button-save-identify'));
    await waitFor(() => expect(props.onIdentify).toHaveBeenCalledWith('c1'));
    expect(posts(calls)).toEqual([COLLECT]);
  });

  it('keeps everything when saving fails', async () => {
    mockFetch({ [COLLECT]: json({ error: 'No' }, 500) });
    open();
    pick([image('1.jpg')]);
    type('input-location', 'Garage');
    fireEvent.click(screen.getByTestId('button-save-collection'));
    await waitFor(() => expect(screen.getByTestId('button-save-collection')).toBeEnabled());
    expect(props.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getAllByAltText(/^View/)).toHaveLength(1);
    expect(screen.getByTestId('input-location')).toHaveValue('Garage');
  });
});

describe('suggestions', () => {
  const pickOption = async (field: string, option: string) => {
    fireEvent.focus(screen.getByTestId(`input-${field}`));
    fireEvent.click(within(await screen.findByTestId(`suggestions-${field}`)).getByText(option));
  };

  it('narrows as the owner types, and accepts something new', async () => {
    mockFetch();
    open();
    fireEvent.focus(screen.getByTestId('input-location'));
    expect(within(await screen.findByTestId('suggestions-location')).getAllByRole('option').map((o) => o.textContent)).toEqual(KNOWN.locations);
    type('input-location', 'attic');
    expect(within(screen.getByTestId('suggestions-location')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Lake Street / Attic']);
    type('input-location', 'Shed');
    expect(screen.queryByTestId('suggestions-location')).toBeNull();
  });

  it('fills in where a container was last, which the owner can change', async () => {
    mockFetch();
    open();
    await pickOption('container', 'BIN-014');
    expect(screen.getByTestId('input-location')).toHaveValue('Lake Street / Attic');
    expect(screen.getByTestId('text-location-filled')).toBeInTheDocument();
    // Another container replaces a filled-in location...
    type('input-container', '');
    await pickOption('container', 'BIN-020');
    expect(screen.getByTestId('input-location')).toHaveValue('Lake Street / Garage');
    // ...but never one the owner typed
    type('input-location', 'Shed');
    type('input-container', '');
    await pickOption('container', 'BIN-014');
    expect(screen.getByTestId('input-location')).toHaveValue('Shed');
    fireEvent.click(within(screen.getByTestId('hint-moved')).getByRole('button'));
    expect(screen.getByTestId('input-location')).toHaveValue('Lake Street / Attic');
  });

  it('reuses the saved spelling, and asks about a near match', async () => {
    const calls = mockFetch({ [COLLECT]: json({ id: 'c1', location: 'x', container: null }, 201) });
    open();
    pick([image('1.jpg')]);
    type('input-location', 'lake street/garage');
    type('input-container', 'bin 14');
    fireEvent.click(within(await screen.findByTestId('hint-container')).getByRole('button'));
    expect(screen.getByTestId('input-container')).toHaveValue('BIN-014');
    fireEvent.click(screen.getByTestId('button-save-collection'));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalled());
    const form = calls.find((call) => call.key === COLLECT)!.body as FormData;
    expect([form.get('location'), form.get('container')]).toEqual(['Lake Street / Garage', 'BIN-014']);
  });
});

describe('adding one item', () => {
  it('sends every view to the existing item workflow, with AI unless turned off', async () => {
    const calls = mockFetch({ [ITEM]: json({ id: 'i1', name: 'Drill' }) });
    open();
    fireEvent.click(screen.getByTestId('kind-item'));
    expect(screen.queryByTestId('input-location')).toBeNull();
    pick([image('front.jpg'), image('label.jpg')]);
    fireEvent.click(screen.getByTestId('button-save-item'));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
    expect(posts(calls)).toEqual([ITEM]);
    const form = calls.find((call) => call.key === ITEM)!.body as FormData;
    expect((form.getAll('images') as File[]).map((file) => file.name)).toEqual(['front.jpg', 'label.jpg']);
    expect([form.get('skipAI'), form.get('location')]).toEqual([null, null]);
  });

  it('can be saved without AI, and remembers that choice', async () => {
    const calls = mockFetch({ [ITEM]: json({ id: 'i1', name: 'Untitled Item' }) });
    open();
    fireEvent.click(screen.getByTestId('kind-item'));
    fireEvent.click(screen.getByTestId('checkbox-identify-item'));
    pick([image('front.jpg')]);
    fireEvent.click(screen.getByTestId('button-show-place'));
    type('input-location', 'Shed');
    type('input-container', 'BIN-9');
    fireEvent.click(screen.getByTestId('button-save-item'));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalled());
    const form = calls.find((call) => call.key === ITEM)!.body as FormData;
    expect([form.get('skipAI'), form.get('location')]).toEqual(['true', 'Shed › BIN-9']);
    expect(localStorage.getItem('quickCapture')).toBe('true');
  });
});

describe('photos that cannot be added', () => {
  it('says which and why, and still adds the rest unchanged', () => {
    mockFetch();
    open();
    const good = image('good.jpg', 'image/jpeg', 10);
    pick([good, image('huge.jpg', 'image/jpeg', 14.23), image('phone.heic', 'image/heic')]);
    const problems = screen.getByTestId('text-photo-problems');
    expect(problems).toHaveTextContent('huge.jpg was not added. It is 14.3 MB, and the limit is 10 MB.');
    expect(problems).toHaveTextContent('phone.heic was not added. Use JPEG, PNG or WebP photos.');
    expect(screen.getAllByAltText(/^View/)).toHaveLength(1);
    pick([1, 2, 3, 4].map((n) => image(`${n}.jpg`)));
    expect(screen.getByTestId('text-photo-problems')).toHaveTextContent('1 photo was not added, because 4 is the most.');
    expect(screen.getAllByAltText(/^View/)).toHaveLength(4);
  });
});

it('keeps sorting photos later within reach', () => {
  mockFetch();
  open();
  fireEvent.click(screen.getByTestId('button-batch-capture'));
  expect(props.onSortLater).toHaveBeenCalled();
});
