// Trip saving and history. Stubbed until the database step: every endpoint answers 501.
import { Router } from 'express';
import { HttpError } from './common.js';

// Builds the trip routes (stubs for now)
export function tripRoutes(): Router {
  const router = Router();
  const notYet = () => {
    throw new HttpError(501, 'not_implemented', 'Saving trips arrives with the database step.');
  };
  router.post('/', notYet);
  router.get('/', notYet);
  router.delete('/', notYet);
  router.delete('/:tripId', notYet);
  return router;
}
