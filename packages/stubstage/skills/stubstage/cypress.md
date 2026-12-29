# Mocks in a Cypress test

Needs stubstage 0.5.0 or newer and Cypress 16. End-to-end tests only. Playwright is not needed.

```sh
npm install --save-dev stubstage cypress
```

The mock file is the same as for Playwright: see `mock-file.md`. Import the package in the support file or the spec:

```ts
import 'stubstage/cypress';

it('the cart shows an error', () => {
  cy.stubstage('mocks.stubstage.json', { scene: 'Checkout fails' }).as('stage'); // before cy.visit
  cy.visit('/cart');
  cy.get('[role=alert]').should('be.visible');
  cy.get('@stage').invoke('log').its('entries').should('not.be.empty');
  cy.get('@stage').its('warnings').should('deep.equal', []);
});
```

- A relative path starts at the Cypress project folder. Leave `scene` out to play the file as saved.
- Each test and retry starts without mocks. Call the command once in the test or in `beforeEach`, never in `before`.
- A missing file, a mistake in the file or an unknown scene fails the test with the reason.

## The log and warnings

`log()` is a plain call, not a Promise. It has the requests of the test, also from before a reload, and the shape in `log.md`.

`warnings` lists what was not done. It does not fail the test.

## Limits

- Mocked requests do not show in `cy.intercept` or `cy.wait('@alias')`: use the log.
- Redirects, address, query and header changes are not applied.
- Iframes, other tabs, and another site (`cy.origin`) are not mocked.
- A page without a `<head>` tag can start too late: its first requests get real answers.
- Workers, the HTML page itself, images and scripts are not mocked.
- With `default-src` or `script-src` in `experimentalCspAllowList`, a page policy without eval fails the test.
- Tried only in Electron and Chromium.
