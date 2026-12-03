import * as handlers from '../api/educator/handlers/courses';
import type { AuthenticatedPagesContext } from '../lib/types';
declare const context: AuthenticatedPagesContext;
const responses: Promise<Response>[] = Object.values(handlers).map(handler => handler({}, context, Date.now()));
void responses;
