// Starts the API server.
import { createApp, defaultDeps } from './app.js';

const port = Number(process.env.PORT ?? 3001);
const deps = defaultDeps();

createApp(deps).listen(port, () => {
  console.log(`NavAgent API on http://localhost:${port}`);
  console.log(`  maps: ${deps.providerFactory('none').label}`);
  console.log(`  model: ${deps.modelFactory('none').name}${deps.demoMode() ? ' · demo mode ON' : ''}`);
});
