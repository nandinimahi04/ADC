import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { SidebarComponent } from './shared/components/sidebar/sidebar.component';
import { TopbarComponent } from './shared/components/topbar/topbar.component';
import { AdminSessionService } from './core/services/admin-session.service';

/**
 * Root application shell.
 */
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    SidebarComponent,
    TopbarComponent,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent {

  /**
   * Local admin session (needed for Devices, Logs, Settings and temp cleanup).
   */
  readonly adminSession = inject(AdminSessionService);

  /**
   * Sidebar collapsed state.
   */
  sidebarCollapsed = false;

  /**
   * Receives sidebar state changes.
   */
  onSidebarStateChange(collapsed: boolean): void {
    this.sidebarCollapsed = collapsed;
  }
}