// Starts the API server.
import { createApp, defaultDeps } from './app.js';

const port = Number(process.env.PORT ?? 3001);
const deps = defaultDeps();

// Retention: delete trips older than 30 days and eval events older than 14 days, at startup and then hourly
async function purge() {
  try {
    const r = await deps.tripStore.purgeExpired(new Date());
    if (r.trips || r.events) console.log(`Retention purge: ${r.trips} trips, ${r.events} eval events deleted`);
  } catch (e) {
    console.error('Retention purge failed:', (e as Error).message);
  }
}
purge();
setInterval(purge, 60 * 60 * 1000).unref();

createApp(deps).listen(port, () => {
  console.log(`NavAgent API on http://localhost:${port}`);
  console.log(`  maps: ${deps.providerFactory('none').label}`);
  console.log(`  model: ${deps.modelFactory('none').name}${deps.demoMode() ? ' · demo mode ON' : ''}`);
  console.log(`  storage: ${deps.tripStore.label}`);
});
