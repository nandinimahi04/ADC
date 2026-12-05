import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { DashboardComponent } from './dashboard.component';

describe('DashboardComponent', () => {
  let component: DashboardComponent;
  let fixture: ComponentFixture<DashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([])
      ]
    })
    .compileComponents();

    fixture = TestBed.createComponent(DashboardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    component.ngOnDestroy();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows local AI as On with model, attribution and tier', () => {
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/ai/status').flush({
      success: true,
      data: { provider: 'ollama', available: true, model: { id: 'llama3.2:3b', attribution: 'Built with Llama' }, hardware: { tier: 'mid' } }
    });
    fixture.detectChanges();
    expect(component.aiStatus).toBe('On');
    expect(component.aiDetail).toBe('llama3.2:3b · Built with Llama · mid tier');
    expect(fixture.nativeElement.textContent).toContain('LOCAL AI');
  });

  it('shows local AI as Off (rule-based) when disabled', () => {
    TestBed.inject(HttpTestingController).expectOne('/ai/status').flush({
      success: true, data: { provider: 'none', available: false, hardware: { tier: 'basic' } }
    });
    expect(component.aiStatus).toBe('Off');
    expect(component.aiDetail).toBe('rule-based commands · basic tier');
  });

  it('shows Unknown when AI status cannot be read', () => {
    TestBed.inject(HttpTestingController).expectOne('/ai/status').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(component.aiStatus).toBe('Unknown');
  });
});
