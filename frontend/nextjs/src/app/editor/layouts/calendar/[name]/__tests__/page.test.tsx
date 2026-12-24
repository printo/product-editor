/**
 * Tests for the CalendarLayoutEditor wrapper page
 * (review fix Gap B — phase 6 integration coverage).
 *
 * Covers the load + save + error states that connect the controlled
 * `CalendarLayoutEditor` to real `/api/internal/proxy/*` endpoints, plus the
 * identifier lock for an existing layout (name is immutable once created —
 * 2026-09-16). Uses jest.mock for fetch + next/navigation.
 *
 * The page calls useHeader() (wizard step bar lives in the app header), so
 * every render is wrapped in the real HeaderProvider. The editor itself is
 * a 4-step wizard — Save/Cancel only render on step 4, reached by clicking
 * the `step-4` indicator pill.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Page from '@/app/editor/layouts/calendar/[name]/page';
import { HeaderProvider } from '@/context/HeaderContext';

// ─── Mocks ──────────────────────────────────────────────────────────────────

// The step-2 Fabric canvas needs a real canvas; the mask upload under test doesn't.
jest.mock('@/components/CalendarFabricPreview', () => ({
  CalendarFabricPreview: () => null,
}));

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockParams: { name: string } = { name: 'new' };

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  useParams: () => mockParams,
}));

// Capture fetch URLs/bodies for assertions. Matches the real fetch
// signature (RequestInfo | URL) so it satisfies `typeof global.fetch`.
function makeFetchStub(
  responses: Record<string, { status?: number; body: unknown }>
) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL ? input.href
      : input.url;
    const matchKey = Object.keys(responses).find((k) => url.includes(k));
    if (!matchKey) {
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    }
    const r = responses[matchKey];
    return {
      ok: !r.status || (r.status >= 200 && r.status < 300),
      status: r.status ?? 200,
      json: async () => r.body,
      __init: init, // expose for body assertion if needed
    } as unknown as Response;
  });
}

const STYLE_RESPONSE = {
  name: 'modern-genz',
  palettes: [
    {
      name: 'butter',
      label: 'Butter & Purple',
      bg: '#FEF3C7', month: '#A855F7', weekday: '#A855F7',
      grid: '#FBCFE8', date: '#0F172A', pill: '#CCFBF1',
      dotCycle: ['#A855F7', '#EC4899', '#0EA5E9'],
    },
  ],
};

const HOLIDAYS_RESPONSE = {
  year: new Date().getFullYear(),
  locale: 'en-IN',
  events: [{ date: `${new Date().getFullYear()}-01-26`, name: 'Republic Day', color: '#DC2626' }],
};

const EXISTING_LAYOUT = {
  name: 'family_calendar',
  productType: 'calendar',
  canvas: { width: 1500, height: 2100, widthMm: 127, heightMm: 177.8, dpi: 300 },
  frames: [{ x: 0.05, y: 0.05, width: 0.9, height: 0.42 }],
  calendars: [{ x: 0.05, y: 0.55, width: 0.9, height: 0.42 }],
  calendar: {
    themePreset: 'modern-minimalist',
    calendarType: 'english',
    weekStart: 'sunday',
    holidaySource: { enabled: true, locale: 'en-IN', showInCells: true },
  },
  monthRange: { count: 12, defaultYear: 'current' },
};

function renderPage() {
  return render(
    <HeaderProvider>
      <Page />
    </HeaderProvider>
  );
}

/** Jump to the wizard's Review step, where Save/Cancel live. */
async function goToReviewStep() {
  await userEvent.click(screen.getByTestId('step-4'));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.name = 'new';  // default; individual tests override
});

afterEach(() => {
  // Reset the global fetch override so cross-test pollution can't sneak in.
  delete (global as unknown as { fetch?: unknown }).fetch;
});

// ─── Loading + new-route flow ───────────────────────────────────────────────

describe('CalendarLayoutEditor wrapper — new route', () => {
  it('shows loading state initially', () => {
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
    });
    renderPage();
    expect(screen.getByText(/Loading calendar layout editor/i)).toBeInTheDocument();
  });

  it('mounts a blank editor after style + holiday fetches resolve', async () => {
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );
    // 'new' route uses the default seed name.
    expect((screen.getByTestId('layout-name') as HTMLInputElement).value)
      .toBe('untitled_calendar');
  });
});

// ─── Existing-layout flow ───────────────────────────────────────────────────

describe('CalendarLayoutEditor wrapper — existing route', () => {
  beforeEach(() => {
    mockParams.name = 'family_calendar';
  });

  it('fetches the layout JSON and populates the editor', async () => {
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'layouts/family_calendar': { body: EXISTING_LAYOUT },
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );
    expect((screen.getByTestId('layout-name') as HTMLInputElement).value)
      .toBe('family_calendar');
  });

  it('renders a "not found" error when the layout fetch 404s', async () => {
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'layouts/family_calendar': { status: 404, body: { detail: 'not found' } },
    });
    renderPage();
    await waitFor(() => expect(screen.getByText(/not found/i)).toBeInTheDocument());
  });

  it('rejects non-calendar layouts with a pointer to the regular editor', async () => {
    const nonCalendar = { ...EXISTING_LAYOUT, productType: 'single' };
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'layouts/family_calendar': { body: nonCalendar },
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByText(/regular layout editor/i)).toBeInTheDocument()
    );
  });
});

// ─── Save flow ──────────────────────────────────────────────────────────────

describe('CalendarLayoutEditor wrapper — save flow', () => {
  it('POSTs the serialised JSON to the ops endpoint and redirects on success (new route)', async () => {
    const fetchStub = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'ops/layouts': { body: { ok: true } },
    });
    global.fetch = fetchStub;
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );
    await goToReviewStep();
    await userEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => {
      // Find the ops POST call.
      const opsCall = fetchStub.mock.calls.find((args) =>
        String(args[0]).includes('/ops/layouts/')
      );
      expect(opsCall).toBeTruthy();
    });
    expect(mockReplace).toHaveBeenCalledWith(
      expect.stringMatching(/\/editor\/layouts\/calendar\//)
    );
  });

  it('uploads a newly chosen mask with the layout as multipart', async () => {
    const fetchStub = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'ops/layouts': { body: { ok: true } },
    });
    global.fetch = fetchStub;
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );
    await userEvent.click(screen.getByTestId('step-2'));
    const png = new File(['png'], 'desk_frame.png', { type: 'image/png' });
    await userEvent.upload(screen.getByTestId('mask-file-input'), png);
    await goToReviewStep();
    await userEvent.click(screen.getByTestId('save-btn'));
    let init: RequestInit | undefined;
    await waitFor(() => {
      const opsCall = fetchStub.mock.calls.find((args) => String(args[0]).includes('/ops/layouts/'));
      expect(opsCall).toBeTruthy();
      init = opsCall![1];
    });
    const form = init!.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect((form.get('mask') as File).name).toBe('desk_frame.png');
    expect(JSON.parse(form.get('layout_data') as string).productType).toBe('calendar');
    expect(init!.headers).toBeUndefined();
  });

  it('locks the identifier for an existing layout and sends display_name instead of a rename', async () => {
    // `name` became immutable once created on 2026-09-16 — a rename broke
    // printo.in's embed for real because their iframe URL hardcodes it.
    mockParams.name = 'family_calendar';
    const fetchStub = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'layouts/family_calendar': { body: { ...EXISTING_LAYOUT, displayName: 'Family Calendar' } },
      'ops/layouts': { body: { ok: true } },
    });
    global.fetch = fetchStub;
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );

    // The identifier input is disabled for an existing layout — there is no
    // way to type into it, let alone rename via it.
    const nameInput = screen.getByTestId('layout-name') as HTMLInputElement;
    expect(nameInput).toBeDisabled();
    expect(nameInput.value).toBe('family_calendar');

    // Display name is the field that's still freely editable.
    const displayNameInput = screen.getByTestId('layout-display-name') as HTMLInputElement;
    expect(displayNameInput.value).toBe('Family Calendar');
    await userEvent.clear(displayNameInput);
    await userEvent.type(displayNameInput, 'Family Calendar 2026');

    await goToReviewStep();
    await userEvent.click(screen.getByTestId('save-btn'));

    await waitFor(() => {
      const opsCall = fetchStub.mock.calls.find((args) =>
        String(args[0]).includes('/ops/layouts/family_calendar')
      );
      expect(opsCall).toBeTruthy();
      const init = opsCall![1] as RequestInit;
      const body = JSON.parse(String(init.body));
      expect(body.old_name).toBeUndefined();
      expect(body.name).toBe('family_calendar');
      expect(body.display_name).toBe('Family Calendar 2026');
    });
  });

  it('shows the server error message when save fails', async () => {
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'ops/layouts': { status: 400, body: { detail: 'layout name conflict' } },
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );
    await goToReviewStep();
    await userEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('save-error')).toHaveTextContent(/layout name conflict/i)
    );
  });

  it('Cancel navigates to /editor/layouts', async () => {
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('calendar-layout-editor')).toBeInTheDocument()
    );
    await goToReviewStep();
    await userEvent.click(screen.getByTestId('cancel-btn'));
    expect(mockPush).toHaveBeenCalledWith('/editor/layouts');
  });
});

describe('unsaved changes', () => {
  const back = () => act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
  const question = () => screen.queryByRole('alertdialog', { name: 'Your changes are not saved' });
  const openExisting = async () => {
    mockParams.name = 'family_calendar';
    global.fetch = makeFetchStub({
      'calendar-styles/modern-genz': { body: STYLE_RESPONSE },
      'holidays/en-IN': { body: HOLIDAYS_RESPONSE },
      'ops/layouts': { body: { layout: { maskUrl: '/api/layouts/masks/desk.png' } } },
      'layouts/family_calendar': { body: { ...EXISTING_LAYOUT, displayName: 'Family Calendar' } },
    });
    renderPage();
    await screen.findByTestId('calendar-layout-editor');
  };
  beforeEach(() => {
    jest.spyOn(window.history, 'pushState');
    jest.spyOn(window.history, 'back').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('Cancel and Back ask before a changed form is lost', async () => {
    await openExisting();
    expect(window.history.pushState).not.toHaveBeenCalled();
    await userEvent.type(screen.getByTestId('layout-display-name'), ' X');
    expect(window.history.pushState).toHaveBeenCalledTimes(1);

    back();
    await userEvent.click(screen.getByRole('button', { name: 'Stay here' }));
    expect(question()).toBeNull();
    expect((screen.getByTestId('layout-display-name') as HTMLInputElement).value).toBe('Family Calendar X');

    await goToReviewStep();
    await userEvent.click(screen.getByTestId('cancel-btn'));
    expect(question()).not.toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Lose changes' }));
    // Over the history step, not after it.
    expect(mockReplace).toHaveBeenCalledWith('/editor/layouts');
  });

  it('nothing is asked once the change is undone or saved', async () => {
    await openExisting();
    await userEvent.type(screen.getByTestId('layout-display-name'), 'X{Backspace}');
    expect(window.history.back).toHaveBeenCalledTimes(1);
    await userEvent.type(screen.getByTestId('layout-display-name'), 'X');
    await userEvent.click(screen.getByTestId('step-2'));
    await userEvent.upload(screen.getByTestId('mask-file-input'), new File(['png'], 'desk.png', { type: 'image/png' }));
    await goToReviewStep();
    await userEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(window.history.back).toHaveBeenCalledTimes(2));
    // Locked until it has gone back to the list by itself.
    await screen.findByTestId('save-success-toast');
    expect(screen.getByTestId('calendar-layout-editor')).toHaveAttribute('inert');
    await waitFor(() => expect(mockPush).toHaveBeenCalled(), { timeout: 3000 });
    expect(question()).toBeNull();
    expect(mockPush).toHaveBeenCalledWith('/editor/layouts');
  });

  it('a save that fails still asks', async () => {
    await openExisting();
    await userEvent.type(screen.getByTestId('layout-display-name'), 'X');
    let answer!: (r: unknown) => void;
    global.fetch = jest.fn(() => new Promise((resolve) => { answer = resolve; })) as unknown as typeof fetch;
    await goToReviewStep();
    await userEvent.click(screen.getByTestId('save-btn'));
    // While it runs the form takes no edits, and the step is gone so a new layout's address replaces the form's.
    expect(screen.getByTestId('calendar-layout-editor')).toHaveAttribute('inert');
    expect(window.history.back).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ ok: false, status: 500, json: async () => ({}) }); });
    await screen.findByTestId('save-error');
    expect(screen.getByTestId('calendar-layout-editor')).not.toHaveAttribute('inert');
    await userEvent.click(screen.getByTestId('cancel-btn'));
    expect(question()).not.toBeNull();
  });
});
