import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';

import { AdminSessionService } from '../services/admin-session.service';

/**
 * Adds the local admin session token to same-origin agent requests.
 *
 * Only relative URLs (same origin as the agent that served this UI) get the
 * token; it is never attached to requests for other origins.
 */
export const adminAuthInterceptor: HttpInterceptorFn = (req, next) => {
  const session = inject(AdminSessionService);
  const token = session.getToken();

  const isSameOrigin = req.url.startsWith('/') && !req.url.startsWith('//');

  if (!token || !isSameOrigin) {
    return next(req);
  }

  const authorized = req.clone({
    setHeaders: { Authorization: `Bearer ${token}` }
  });

  return next(authorized).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 401) {
        session.markExpired();
      }
      return throwError(() => error);
    })
  );
};
