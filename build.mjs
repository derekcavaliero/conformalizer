import * as esbuild from 'esbuild';
import pkg from './package.json' with { type: 'json' };

const watch = process.argv.includes('--watch');

const buildOptions = {
  entryPoints: ['src/index.ts'],
  define: {
    '__VERSION__': JSON.stringify(pkg.version),
  },
  bundle: true,
  outfile: 'dist/conformalizer.js',
  format: 'iife',
  target: 'es2022',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
};

if (watch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('Watching for changes...');
} else {
  await esbuild.build(buildOptions);
  console.log('Build complete: dist/conformalizer.js');
}
