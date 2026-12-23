import { spawn } from 'node:child_process';
import { readdir, rm } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(appDir, '.test-build');
const entry = {
  formats: path.join(appDir, 'src/export/formats.ts'),
  solverFormats: path.join(appDir, 'src/export/solverFormats.ts'),
  scale: path.join(appDir, 'src/viewer/scale.ts'),
  scaleBar: path.join(appDir, 'src/viewer/scaleBar.ts'),
  edgeOverlay: path.join(appDir, 'src/viewer/edgeOverlay.ts'),
  snapshot: path.join(appDir, 'src/viewer/snapshot.ts'),
  externalGeometry: path.join(appDir, 'src/import/externalGeometry.ts'),
  stl: path.join(appDir, 'src/import/stl.ts'),
  diagnostics: path.join(appDir, 'src/geometry/diagnostics.ts'),
  validation: path.join(appDir, 'src/geometry/validation.ts'),
  cleaning: path.join(appDir, 'src/geometry/cleaning.ts'),
  cleaningClient: path.join(appDir, 'src/geometry/cleaningClient.ts'),
  cleanedStage: path.join(appDir, 'src/geometry/cleanedStage.ts'),
  pointFilter: path.join(appDir, 'src/geometry/pointFilter.ts'),
  pointFilterClient: path.join(appDir, 'src/geometry/pointFilterClient.ts'),
  filteredStage: path.join(appDir, 'src/geometry/filteredStage.ts'),
  planeCut: path.join(appDir, 'src/geometry/planeCut.ts'),
  planeCutClient: path.join(appDir, 'src/geometry/planeCutClient.ts'),
  planeCutStage: path.join(appDir, 'src/geometry/planeCutStage.ts'),
  labels: path.join(appDir, 'src/geometry/labels.ts'),
  coordinateFrame: path.join(appDir, 'src/geometry/coordinateFrame.ts'),
  report: path.join(appDir, 'src/geometry/report.ts'),
  workerClient: path.join(appDir, 'src/geometry/workerClient.ts'),
  geometryExportClient: path.join(appDir, 'src/export/geometryWorkerClient.ts'),
  geometryExportWorker: path.join(appDir, 'src/export/geometry.worker.ts'),
  zipLimits: path.join(appDir, 'src/export/zipLimits.ts'),
  zipSchema: path.join(appDir, 'src/export/zipSchema.ts'),
  zipReferences: path.join(appDir, 'src/export/zipReferences.ts'),
  importFiles: path.join(appDir, 'src/capture/importFiles.ts'),
  frameExtract: path.join(appDir, 'src/capture/frameExtract.ts'),
  cameraError: path.join(appDir, 'src/capture/cameraError.ts'),
  videoFrames: path.join(appDir, 'src/db/videoFrames.ts'),
  projectValidation: path.join(appDir, 'src/ui/projectValidation.ts'),
  route: path.join(appDir, 'src/ui/route.ts'),
  qualityReport: path.join(appDir, 'src/report/qualityReport.ts'),
  projectListFilter: path.join(appDir, 'src/ui/projectListFilter.ts'),
  duplicateProject: path.join(appDir, 'src/db/duplicateProject.ts'),
};

// Bundle TypeScript with the application's existing compiler. Node 20.19+ can
// execute these modules without experimental TypeScript stripping or a loader.
try {
  const tests = (await readdir(path.join(appDir, 'tests')))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => path.join(appDir, 'tests', name));
  if (tests.length === 0) throw new Error('No test files found in app/tests.');

  await build({
    root: appDir,
    configFile: false,
    logLevel: 'warn',
    worker: { format: 'es' },
    build: {
      outDir: buildDir,
      emptyOutDir: true,
      target: 'node20',
      minify: false,
      lib: {
        entry,
        formats: ['es'],
        fileName: (_format, name) => `${name}.mjs`,
      },
      rollupOptions: {
        external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
        output: { chunkFileNames: '[name]-[hash].mjs' },
      },
    },
  });

  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', ...tests], {
      cwd: appDir,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} finally {
  await rm(buildDir, { recursive: true, force: true });
}
