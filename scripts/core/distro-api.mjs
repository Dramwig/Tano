// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Resolve public names through the package map, including re-exported functions.
const root = resolve('packages/workbench');
const read = file => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');
const paths = {};
for (const pkg of ['workbench', 'distro-docs']) {
  const manifest = JSON.parse(read('../' + pkg + '/package.json'));
  for (const [entry, file] of Object.entries(manifest.exports)) {
    if (entry === './distro' && pkg === 'workbench' || entry.startsWith('./distro/')) {
      paths[manifest.name + entry.slice(1)] = resolve(root, '..', pkg, file);
    }
  }
}
const entries = Object.keys(paths).sort();
const config = ts.readConfigFile('tsconfig.base.json', ts.sys.readFile).config;
const options = ts.convertCompilerOptionsFromJson(config.compilerOptions, process.cwd()).options;
const program = ts.createProgram(entries.map(name => resolve(root, paths[name])), options);
const checker = program.getTypeChecker();
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
const services = new Set([
  'WORKBENCH_API_VERSION', 'isCompatibleWorkbenchApi',
  'DistroProductIdentity', 'DistroDefaultLayout', 'DistroFeatureDeclaration',
  'DistroNativeRequirements', 'DistroManifestMetadata', 'DistroManifest', 'DistroModuleEntry', 'DistroModuleExposure',
  'distroEntryExposure', 'listDistroMarketplaceModules', 'listDistroBuiltinSandboxModules',
  'listDistroCompanionModules', 'listDistroExperimentalModules', 'DescribedDistroModule',
  'ResourceSchemeContribution', 'BufferProviderContribution', 'ViewSlotContribution',
  'AgentToolContribution',
  'ObjectRecord', 'PersonalPlanDraft', 'WorkbenchPlansService',
  'WorkbenchAssistantService', 'WorkbenchAssistantHandle',
]);
const lines = ['// SPDX-License-Identifier: Apache-2.0'];
for (const entry of entries) {
  const file = program.getSourceFile(resolve(root, paths[entry]));
  lines.push('', '// ' + entry);
  const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(file));
  for (const symbol of symbols.sort((a, b) => a.name < b.name ? -1 : 1)) {
    if (entry.endsWith('/distro') && !services.has(symbol.name)) continue;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = target.declarations?.[0];
    if (!declaration) throw new Error('Missing declaration for ' + symbol.name);
    if (ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration)) {
      lines.push(printer.printNode(ts.EmitHint.Unspecified, declaration, declaration.getSourceFile()));
    } else {
      const type = checker.getTypeOfSymbolAtLocation(target, declaration);
      lines.push(symbol.name + ': ' + checker.typeToString(type, declaration, ts.TypeFormatFlags.NoTruncation));
    }
  }
}
const snapshot = 'api/distro.api.txt';
const output = lines.join('\n') + '\n';
if (process.argv.includes('--update')) writeFileSync(resolve(root, snapshot), output);
else if (read(snapshot) !== output) throw new Error('Review the distro API change and run npm run distro:api:update');
