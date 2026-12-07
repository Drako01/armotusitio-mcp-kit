import { Ajv, type ValidateFunction } from 'ajv';
import { errorMessage } from './errors.ts';
import type { ServerDefinition } from './tool.ts';

export interface ToolValidators {
	input: ValidateFunction;
	output?: ValidateFunction;
}

export interface CompiledTools {
	ajv: Ajv;
	validators: Map<string, ToolValidators>;
}

function compile(ajv: Ajv, owner: string, schema: object): ValidateFunction {
	try {
		return ajv.compile(schema);
	} catch (error) {
		throw new TypeError(owner + ' schema is not valid: ' + errorMessage(error));
	}
}

/** Compiles every tool schema in strict mode; a schema Ajv refuses throws a TypeError naming the tool. */
export function compileTools(definition: ServerDefinition): CompiledTools {
	const ajv = new Ajv({ strict: true, allErrors: false });
	const validators = new Map<string, ToolValidators>();
	for (const tool of definition.tools) {
		validators.set(tool.name, {
			input: compile(ajv, tool.name + ' input', tool.inputSchema),
			...(tool.outputSchema ? { output: compile(ajv, tool.name + ' output', tool.outputSchema) } : {})
		});
	}
	return { ajv, validators };
}
