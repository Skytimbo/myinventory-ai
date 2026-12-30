import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { Collection } from '@shared/schema';
import { Collections } from '@/components/Collections';
import { inPlace, matchesCollection, nearDuplicate, places, savedSpelling } from '@/lib/collections';
import { queryClient } from '@/lib/queryClient';

const collection = (id: string, extra: Partial<Collection> = {}) => ({
  id, location: 'Lake Street / Living room / Bookcase / Shelf 1', container: null, description: null, savedAt: '2026-12-30T00:00:00.000Z',
  photos: ['a', 'b'].map((name) => ({ id: `${id}-${name}`, objectPath: `/objects/photos/${id}-${name}.jpg` })), items: [], identification: 'none', ...extra,
}) as Collection;
const all = [
  collection('one', { container: 'BIN-014', description: 'Travel books' }),
  collection('two', { location: 'Lake Street / Garage / Shelf 10', description: 'Paint' }),
  collection('three', { location: 'lake street / Living room / Bookcase / Shelf 2' }),
];
const find = (query: string) => all.filter((entry) => matchesCollection(entry, query)).map((entry) => entry.id);

describe('finding collections', () => {
  it('searches location, description and container by words in any order', () => {
    expect(find('')).toEqual(['one', 'two', 'three']);
    expect(find('living SHELF')).toEqual(['one', 'three']);
    expect(find('paint garage')).toEqual(['two']);
    expect(find('attic')).toEqual([]);
  });

  it('tells Shelf 1 from Shelf 10, and accepts container IDs typed loosely', () => {
    expect(find('shelf 1')).toEqual(['one']);
    expect(find('BIN-014')).toEqual(['one']);
    expect(find('bin014')).toEqual(['one']);
    expect(find('14')).toEqual(['one']);
  });

  it('browses by any surrounding place, ignoring case', () => {
    expect(places(all)).toEqual([
      'Lake Street', 'Lake Street / Garage', 'Lake Street / Garage / Shelf 10', 'Lake Street / Living room',
      'Lake Street / Living room / Bookcase', 'Lake Street / Living room / Bookcase / Shelf 1', 'lake street / Living room / Bookcase / Shelf 2',
    ]);
    expect(all.filter((entry) => inPlace(entry, 'Lake Street / Living room')).map((entry) => entry.id)).toEqual(['one', 'three']);
  });

  it('keeps one spelling of a place, and asks rather than assumes when unsure', () => {
    const saved = ['BIN-014', 'BIN-1-4', 'Box 100'];
    expect(savedSpelling(' bin-014 ', saved)).toBe('BIN-014');
    expect(savedSpelling('Bin 14', saved)).toBe('Bin 14');
    expect(nearDuplicate('Bin 14', saved)).toBe('BIN-014');
    expect(nearDuplicate('bin014', saved)).toBe('BIN-014');
    for (const different of ['BIN-014', 'BIN-15', 'Box 10', 'Box 1000', 'BIN', '']) expect(nearDuplicate(different, saved)).toBeNull();
    expect(savedSpelling('lake street/garage', ['Lake Street / Garage'])).toBe('Lake Street / Garage');
    expect(nearDuplicate('Garage / Shelf1', ['Garage / Shelf 1'])).toBe('Garage / Shelf 1');
  });
});

describe('Collections', () => {
  beforeEach(() => queryClient.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  function Page() {
    const [openId, setOpenId] = useState<string | null>(null);
    return <Collections openId={openId} onOpen={setOpenId} identifying={false} onIdentifying={() => undefined} />;
  }
  const show = (collections: Collection[], known = { locations: [] as string[], containers: [] as object[] }) => {
    const calls: Array<{ key: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ key: `${init?.method ?? 'GET'} ${url}`, body: init?.body });
      return new Response(JSON.stringify(url === '/api/places' ? known : collections), { status: 200 });
    }));
    render(<QueryClientProvider client={queryClient}><Page /></QueryClientProvider>);
    return calls;
  };

  it('browses with small copies and opens originals', async () => {
    show(all);
    const card = await screen.findByTestId('collection-one');
    expect(card.querySelector('img')).toHaveAttribute('src', '/objects/photos/one-a.jpg?size=small');
    fireEvent.click(card);
    expect(screen.getByAltText('View 1 of 2')).toHaveAttribute('src', '/objects/photos/one-a.jpg');
    expect(screen.getByAltText('View 1 of 2').closest('a')).toHaveAttribute('href', '/objects/photos/one-a.jpg');
  });

  it('does not suggest an entry back to itself while it is being corrected', async () => {
    const old = { location: 'Garage / Shelf1', container: 'BIN14' };
    show([collection('one', old)], { locations: [old.location, 'Attic'], containers: [{ id: old.container, location: old.location }, { id: 'BOX-1', location: 'Attic' }] });
    fireEvent.click(await screen.findByTestId('collection-one'));
    fireEvent.click(screen.getByTestId('button-edit-collection'));
    // Another container's place is offered, which also shows that the saved places have loaded
    fireEvent.change(screen.getByTestId('input-container'), { target: { value: 'box-1' } });
    expect(await screen.findByTestId('hint-moved')).toHaveTextContent('Attic');
    fireEvent.change(screen.getByTestId('input-container'), { target: { value: 'BIN14' } });
    fireEvent.change(screen.getByTestId('input-location'), { target: { value: 'Garage / Shelf 1' } });
    for (const hint of ['location', 'moved']) expect(screen.queryByTestId(`hint-${hint}`)).toBeNull();
    fireEvent.change(screen.getByTestId('input-container'), { target: { value: 'BIN-14' } });
    expect(screen.queryByTestId('hint-container')).toBeNull();
  });

  it('edits the details and sends nothing about photos', async () => {
    const calls = show(all);
    fireEvent.click(await screen.findByTestId('collection-one'));
    fireEvent.click(screen.getByTestId('button-edit-collection'));
    fireEvent.change(screen.getByTestId('input-location'), { target: { value: '' } });
    expect(screen.getByTestId('button-save-details')).toBeDisabled();
    fireEvent.change(screen.getByTestId('input-location'), { target: { value: 'Attic' } });
    fireEvent.change(screen.getByTestId('input-container'), { target: { value: '' } });
    expect(screen.getAllByAltText(/^View/)).toHaveLength(2);
    fireEvent.click(screen.getByTestId('button-save-details'));
    await waitFor(() => expect(screen.queryByTestId('form-edit-collection')).toBeNull());
    const patch = calls.find((call) => call.key === 'PATCH /api/collections/one')!;
    expect(JSON.parse(String(patch.body))).toEqual({ location: 'Attic', container: '', description: 'Travel books' });
    expect(screen.getByTestId('button-identify-collection')).toBeInTheDocument();
  });

  it('opens a collection and steps through its photos', async () => {
    show(all);
    fireEvent.click(await screen.findByTestId('collection-one'));
    expect(screen.getAllByAltText(/^View/).map((view) => view.getAttribute('src'))).toEqual(['/objects/photos/one-a.jpg', '/objects/photos/one-b.jpg']);
    expect(screen.getByTestId('button-previous-view')).toBeDisabled();
    fireEvent.click(screen.getByTestId('button-next-view'));
    expect(screen.getByTestId('text-gallery-position')).toHaveTextContent('2 of 2');
    expect(screen.getByTestId('button-next-view')).toBeDisabled();
  });

  it('lists identified items instead of offering to identify again', async () => {
    show([collection('one', { items: [{ id: 'i', name: 'Atlas' }], identification: 'saved' })]);
    fireEvent.click(await screen.findByTestId('collection-one'));
    expect(screen.getByTestId('collection-items')).toHaveTextContent('Atlas');
    expect(screen.queryByTestId('button-identify-collection')).toBeNull();
  });
});
