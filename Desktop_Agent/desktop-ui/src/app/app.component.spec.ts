import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { AppComponent } from './app.component';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([])
      ]
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should start with the sidebar expanded and track collapse changes', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;

    expect(app.sidebarCollapsed).toBeFalse();

    app.onSidebarStateChange(true);
    expect(app.sidebarCollapsed).toBeTrue();

    app.onSidebarStateChange(false);
    expect(app.sidebarCollapsed).toBeFalse();
  });

  it('should render the shell: sidebar, topbar and router outlet', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelector('.app-shell app-sidebar')).not.toBeNull();
    expect(compiled.querySelector('.application-area app-topbar')).not.toBeNull();
    expect(compiled.querySelector('main.page-content router-outlet')).not.toBeNull();
  });
});
