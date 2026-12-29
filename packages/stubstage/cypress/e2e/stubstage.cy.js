// Issue 233. Run with `pnpm test:cypress`.
const FILE = 'fixtures/all.stubstage.json';
const LATE = 'A page ran its own scripts before the mocks were in place, so its first requests may have got real answers. Add a <head> tag to the page.';
const MOCKED = { fetch: 'mock fetch', xhr: 'mock xhr', sse: ['one', 'two'], ws: ['welcome', 'pong'] };

/** The lines in the command log. */
let shown = [];
Cypress.on('log:added', (entry) => {
  if (entry.name === 'stubstage') shown.push(entry.message);
});

beforeEach(() => {
  shown = [];
  cy.request('/__reset');
});

const hits = () => cy.request('/__hits').its('body');
/** The page has all its answers. */
const answers = () =>
  cy.window().its('out').should((out) => {
    expect(out, 'fetch and xhr').to.include.keys('fetch', 'xhr');
    expect(out.sse, 'sse').to.have.length(2);
    expect(out.ws, 'ws').to.have.length(2);
  });
const mocked = () => {
  answers().should('deep.equal', MOCKED);
  cy.window().its('native').should('equal', false);
};
/** The test fails with a message that `check` accepts. */
const failsWith = (done, check) =>
  cy.on('fail', (error) => {
    try {
      check(error.message);
      done();
    } catch (e) {
      done(e);
    }
    return false;
  });

it('#233 AC-1: all four request kinds of the first script are mocked, after a reload, a link and with a policy too', () => {
  cy.stubstage(FILE).as('stage');
  cy.visit('/');
  mocked();
  cy.reload();
  mocked();
  cy.get('a').click();
  cy.location('pathname').should('equal', '/two');
  mocked();
  cy.visit('/csp');
  mocked();
  hits().should('deep.equal', []);
  // AC-5: all four loads are in one log, oldest first. AC-9: these pages give no warning.
  cy.get('@stage').invoke('log').should((log) => {
    expect(log).to.include({ format: 'stubstage-log', version: 1, seen: 16, dropped: 0, filter: null });
    expect(log.source.tool).to.equal('cli');
    expect(log.source.page).to.match(/\/csp$/);
    expect(log.entries.map((e) => e.who)).to.deep.equal(Array(16).fill('mock'));
    const times = log.entries.map((e) => e.time);
    expect(times).to.deep.equal([...times].sort());
  });
  cy.get('@stage').its('warnings').should('deep.equal', []);
});

/** The page's answers and the log without its times, to be the same as `expected` from Playwright. */
const sameAs = (expected, seen) =>
  cy.get('@stage').invoke('log').then((log) => {
    expect(JSON.parse(JSON.stringify(seen))).to.deep.equal(expected.answers);
    expect(log.entries.map((entry) => Cypress._.omit(entry, 'time'))).to.deep.equal(expected.entries);
  });
const inPlaywright = (path) => cy.task('playwright', { url: Cypress.config('baseUrl'), path, file: FILE, scene: 'Busy' }, { timeout: 90000 });

it('#233 AC-2: the same file and steps give the same answers and log as in Playwright', () => {
  inPlaywright('/steps').then((expected) => {
    const seen = [];
    const read = () => cy.window().its('out').should('exist').then((out) => seen.push(out));
    cy.stubstage(FILE, { scene: 'Busy' }).as('stage');
    cy.visit('/steps');
    read();
    cy.reload();
    read();
    cy.get('a').click();
    cy.location('pathname').should('equal', '/steps2');
    read();
    sameAs(expected, seen);
    cy.then(() => {
      // What the steps are there for: a tab counter that goes on, the scene, all four kinds, mocked and real.
      expect(expected.answers.map((a) => a[0][1])).to.deep.equal(['one', 'two', 'three']);
      expect(expected.answers[0][4]).to.deep.equal([503, 'busy']);
      expect([...new Set(expected.entries.map((e) => e.kind))].sort()).to.deep.equal(['eventsource', 'fetch', 'websocket', 'xhr']);
      expect([...new Set(expected.entries.map((e) => e.who))].sort()).to.deep.equal(['mock', 'real']);
    });
  });
});

it('#233 AC-2: a missed request is the same too: the counter limit of a page', () => {
  inPlaywright('/limit').then((expected) => {
    cy.stubstage(FILE, { scene: 'Busy' }).as('stage');
    cy.visit('/limit');
    cy.window().its('out', { timeout: 60000 }).should('deep.equal', ['real']);
    cy.window().then((w) => sameAs(expected, [w.out]));
    cy.then(() => expect(expected.entries.at(-1).who).to.equal('missed'));
  });
});

it('#233 AC-3: a scene by id or name is on; without one the file plays as saved; the file is not changed', () => {
  cy.readFile(FILE, null).then((before) => {
    cy.stubstage(`${Cypress.config('projectRoot')}/${FILE}`, { scene: 'busy' });
    cy.visit('/blank');
    cy.window().then((w) => w.fetch('/api/scene')).then((r) => r.text()).should('equal', 'busy');
    cy.readFile(FILE, null).should('deep.equal', before);
  });
});

it('#233 AC-3: without a scene the file plays as saved', () => {
  cy.stubstage(FILE);
  cy.visit('/blank');
  cy.window().then((w) => w.fetch('/api/scene')).then((r) => r.text()).should('equal', 'real');
});

it('#233 AC-4: a missing file fails the test and names the file', (done) => {
  failsWith(done, (message) => expect(message).to.include('gone.stubstage.json'));
  cy.stubstage('fixtures/gone.stubstage.json');
});

for (const [what, options] of [
  ['a file with mistakes', { file: 'fixtures/bad.stubstage.json' }],
  ['an unknown scene', { file: FILE, scene: 'nope' }],
]) {
  it(`#233 AC-4: ${what} fails with the message Playwright users get`, (done) => {
    cy.task('playwrightError', options).then((expected) => {
      expect(expected).to.include(options.file.split('/').pop());
      failsWith(done, (message) => expect(message).to.include(expected));
      cy.stubstage(options.file, { scene: options.scene });
    });
  });
}

it('#233 AC-5: the log keeps 1,000 entries and counts older ones as dropped', () => {
  cy.stubstage(FILE).as('stage');
  cy.visit('/many');
  cy.window().its('done', { timeout: 30000 }).should('equal', true);
  cy.get('@stage').invoke('log').should((log) => {
    expect([log.seen, log.dropped, log.entries.length]).to.deep.equal([1005, 5, 1000]);
  });
});

describe('#233 AC-6: each test starts without mocks', () => {
  /** The first load of a page with a tab counter: cue 1, and only its own requests in the log. */
  const fresh = () => {
    cy.stubstage(FILE).as('stage');
    cy.visit('/steps');
    cy.window().its('out').should((out) => expect(out[0]).to.deep.equal([200, 'one']));
    cy.get('@stage').invoke('log').its('seen').should('equal', 6);
  };
  const real = () => {
    cy.visit('/blank');
    cy.window().then((w) => w.fetch('/api/fetch')).then((r) => r.text()).should('equal', 'real');
  };

  it('#233 AC-6: a test with mocks', fresh);
  it('#233 AC-6: the next test has none, and starts its log and counters new', () => {
    real();
    fresh();
  });
  it('#233 AC-6: so does a retry', { retries: 1 }, () => {
    if (Cypress.currentRetry > 0) real();
    fresh();
    cy.then(() => {
      if (Cypress.currentRetry === 0) throw new Error('fails once, to be retried');
    });
  });
});

describe('#233 AC-6: without test isolation', { testIsolation: false }, () => {
  it('#233 AC-6: a page with mocks', () => {
    cy.stubstage(FILE);
    cy.visit('/blank');
    cy.window().then((w) => w.fetch('/api/fetch')).then((r) => r.text()).should('equal', 'mock fetch');
  });
  it('#233 AC-6: the same page has none in the next test', () => {
    cy.window().then((w) => w.fetch('/api/fetch')).then((r) => r.text()).should('equal', 'real');
  });
});

it('#233 AC-7: a second cy.stubstage fails', (done) => {
  failsWith(done, (message) => expect(message).to.include('already has a stage'));
  cy.stubstage(FILE);
  cy.stubstage(FILE);
});

it('#233 AC-8 AC-10: network changes give a warning, in the command log too, and the other parts play', () => {
  cy.stubstage('fixtures/net.stubstage.json').then((stage) => {
    const expected = [
      'Mock "skipped": skipped as a whole, as in the panel: match.body: network changes can only use methods, url and page URL conditions',
      'Mock "answer and header": its redirect, address, query and header changes are not applied in Cypress',
      'Mock "redirect": its redirect, address, query and header changes are not applied in Cypress',
    ];
    expect(stage.warnings).to.deep.equal(expected);
    expect(shown).to.deep.equal(expected);
  });
  cy.visit('/blank');
  cy.window().then((w) => w.fetch('/api/answer')).then((r) => r.text()).should('equal', 'answered');
  cy.window().then((w) => w.fetch('/api/moved')).then((r) => r.text()).should('equal', 'real');
  hits().should('deep.equal', ['/api/moved']);
});

it('#233 AC-9 AC-10: a page without a <head> gives one warning and does not fail', () => {
  cy.stubstage(FILE).as('stage');
  cy.visit('/nohead');
  // The first script ran before the mocks: it has the browser's own fetch and gets the server's answer.
  cy.window().its('native').should('equal', true);
  cy.window().its('out.fetch').should('equal', 'real');
  cy.reload();
  cy.window().its('out.fetch').should('equal', 'real');
  cy.get('@stage').its('warnings').should('deep.equal', [LATE]);
  cy.then(() => expect(shown).to.deep.equal([LATE]));
});
