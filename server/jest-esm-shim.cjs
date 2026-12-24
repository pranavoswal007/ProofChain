const path = require('path');
const { pathToFileURL } = require('url');
const tsJest = require('ts-jest').default;

const baseTransformer = tsJest.createTransformer({
  tsconfig: { allowJs: true, isolatedModules: true },
});

module.exports = {
  process(sourceText, sourcePath, options) {
    const safeUrl = JSON.stringify(pathToFileURL(path.resolve(sourcePath)).href);
    const patched = sourceText.replace(/import\.meta\.url/g, safeUrl);
    return baseTransformer.process(patched, sourcePath, options);
  },
};
