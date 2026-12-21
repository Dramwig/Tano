import { describe, expect, it } from 'vitest';
import schema from '../manifest.schema.json';
import { parsePluginManifest } from './plugins/extensions';

describe('manifest.schema.json parity with parsePluginManifest', () => {
  const defs = schema.$defs;
  const execProps = defs.executableManifest.properties;

  it('restricts discovery hints to bounded static identifiers', () => {
    const manifest = {
      manifestVersion: 2, apiVersion: 1, id: 'demo', name: 'Demo', version: '1.0.0',
      description: 'Demo', objectTypes: [], relationTypes: [], permissions: [], networkOrigins: [],
      nativeCommands: [], commands: [], views: [],
    };
    const schema = execProps.activationHints;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.extensions.maxItems).toBe(50);
    for (const activationHints of [{ extensions: ['../x'] }, { permissions: ['ui'] }, { commands: ['x', 'x'] },
      { schemes: ['bad:'] }, { commands: ['x'.repeat(129)] }, { schemes: Array.from({ length: 51 }, (_, i) => 'a' + i) }]) {
      expect(() => parsePluginManifest({ ...manifest, activationHints })).toThrow(/activationHints/);
    }
  });

  it('matches assistant tool, context provider, service, and activationEvent patterns', () => {
    const toolRe = new RegExp(defs.assistantToolName.pattern);
    const contextRe = new RegExp(defs.assistantContextId.pattern);
    const serviceRe = new RegExp(defs.serviceName.pattern);
    const activationRe = new RegExp(defs.activationEvent.pattern);

    expect(toolRe.test('find_notes')).toBe(true);
    expect(toolRe.test('find.notes')).toBe(false);
    expect(contextRe.test('active_project')).toBe(true);
    expect(contextRe.test('active.project')).toBe(false);
    expect(serviceRe.test('search.full_text')).toBe(true);
    expect(activationRe.test('onCodeBlock:chart')).toBe(true);
    expect(activationRe.test('onCodeBlock:mark-map')).toBe(true);
    expect(activationRe.test('onCodeBlock:Chart')).toBe(false);
    expect(activationRe.test('onCodeBlock:1chart')).toBe(false);
    expect(activationRe.test('onSlashCommand:insert-chart')).toBe(true);
    expect(activationRe.test('onSlashCommand:chart.insert')).toBe(true);
    expect(activationRe.test('onSlashCommand:Bad')).toBe(false);
    expect(activationRe.test('onAssistantTool:find_notes')).toBe(true);
    expect(activationRe.test('onAssistantContext:active_project')).toBe(true);
    expect(activationRe.test('onService:search.full_text')).toBe(true);

    const parsed = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'schema-parity',
      name: 'Schema Parity',
      version: '1.0.0',
      description: 'Validates underscore and dot identifiers consistently',
      objectTypes: [],
      relationTypes: [],
      permissions: ['documents.read', 'ui'],
      networkOrigins: [],
      nativeCommands: [],
      commands: [{ id: 'run', label: 'Run' }],
      slashCommands: [{ id: 'insert-chart', label: 'Insert Chart', command: 'run' }],
      views: [{ id: 'block', label: 'Chart Block', location: 'panel' }],
      codeBlockRenderers: [{ languages: ['chart'], view: 'block' }],
      assistantTools: [
        {
          name: 'find_notes',
          label: 'Find Notes',
          description: 'Search workspace notes',
          effect: 'read',
          parameters: { type: 'object', properties: {} },
        },
      ],
      assistantContextProviders: [
        {
          id: 'active_project',
          label: 'Active Project',
          description: 'Current project context',
        },
      ],
      services: [
        {
          name: 'search.full_text',
          description: 'Full-text search service',
        },
      ],
      activationEvents: [
        'onCodeBlock:chart',
        'onSlashCommand:insert-chart',
        'onAssistantTool:find_notes',
        'onAssistantContext:active_project',
        'onService:search.full_text',
      ],
    });

    expect(parsed.manifestVersion).toBe(2);
    if (parsed.manifestVersion === 2) {
      expect(parsed.assistantTools?.[0]?.name).toBe('find_notes');
      expect(parsed.assistantContextProviders?.[0]?.id).toBe('active_project');
      expect(parsed.services?.[0]?.name).toBe('search.full_text');
    }
  });

  it('keeps array and numeric limits aligned with runtime parser', () => {
    expect(execProps.views.maxItems).toBe(10);
    expect(execProps.automations.maxItems).toBe(10);
    expect(execProps.assistantTools.maxItems).toBe(16);
    expect(execProps.assistantContextProviders.maxItems).toBe(8);
    expect(execProps.services.maxItems).toBe(16);
    expect(execProps.usesServices.maxItems).toBe(20);
    expect(execProps.settingsSchema.maxItems).toBe(30);
    expect(execProps.activationEvents.maxItems).toBe(20);
    expect(execProps.networkOrigins.maxItems).toBe(50);
    expect(execProps.nativeCommands.maxItems).toBe(50);
    expect(defs.codeBlockRendererDefinition.properties.languages.maxItems).toBe(8);
    expect(defs.codeBlockRendererDefinition.properties.height.minimum).toBe(120);
    expect(defs.codeBlockRendererDefinition.properties.height.maximum).toBe(720);
    expect(defs.fileHandlerDefinition.properties.extensions.maxItems).toBe(16);
    expect(defs.slashCommandDefinition.properties.description.maxLength).toBe(120);
    expect(defs.slashCommandDefinition.properties.keywords.maxItems).toBe(10);
  });
});
