import type { EnvironmentProviders } from '@angular/core';
import { Component } from '@angular/core';
import { provideRouter } from '@angular/router';

@Component({ template: '' })
class BlankComponent {}

/**
 * A router that accepts every URL. `provideRouter([])` rejects each
 * navigation with NG04002, and a test that lets the code under test navigate
 * (a sign-out to the login page, a save that opens the detail page) then
 * fails on an unhandled rejection.
 */
export function provideAnyUrlRouter(): EnvironmentProviders {
  return provideRouter([{ path: '**', component: BlankComponent }]);
}
