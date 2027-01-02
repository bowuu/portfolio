// Build-time zero-eval patch for occt-import-js@0.0.23 Emscripten embind invokers.
// Replaces runtime `newFunc(Function, ...)` code generation with equivalent closures
// so STEP/IGES browser uploads succeed without adding 'unsafe-eval' to CSP.

const CRAFT_INVOKER_TARGET =
	`function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc,isAsync){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=usesDestructorStack(argTypes);var returns=argTypes[0].name!=="void";var closureArgs=[humanName,throwBindingError,cppInvokerFunc,cppTargetFunc,runDestructors,argTypes[0],argTypes[1]];for(var i=0;i<argCount-2;++i){closureArgs.push(argTypes[i+2])}if(!needsDestructorStack){for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i){if(argTypes[i].destructorFunction!==null){closureArgs.push(argTypes[i].destructorFunction)}}}let[args,invokerFnBody]=createJsInvoker(argTypes,isClassMethodFunc,returns,isAsync);args.push(invokerFnBody);var invokerFn=newFunc(Function,args)(...closureArgs);return createNamedFunction(humanName,invokerFn)}`;

const CRAFT_INVOKER_REPLACEMENT =
	`function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc,isAsync){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=usesDestructorStack(argTypes);var returns=argTypes[0].name!=="void";var retType=argTypes[0];var classParam=argTypes[1];var paramTypes=argTypes.slice(2);var invokerFn=function(){var destructors=needsDestructorStack?[]:null;var wired=[cppTargetFunc];var thisWired;if(isClassMethodFunc){thisWired=classParam["toWireType"](destructors,this);wired.push(thisWired)}var argsWired=new Array(paramTypes.length);for(var i=0;i<paramTypes.length;++i){argsWired[i]=paramTypes[i]["toWireType"](destructors,arguments[i]);wired.push(argsWired[i])}var rv=cppInvokerFunc.apply(null,wired);if(needsDestructorStack){runDestructors(destructors)}else{if(isClassMethodFunc&&classParam.destructorFunction!==null){classParam.destructorFunction(thisWired)}for(var i=0;i<paramTypes.length;++i){if(paramTypes[i].destructorFunction!==null){paramTypes[i].destructorFunction(argsWired[i])}}}if(returns){return retType["fromWireType"](rv)}};return createNamedFunction(humanName,invokerFn)}`;

const METHOD_CALLER_TARGET =
	`var __emval_get_method_caller=(argCount,argTypes,kind)=>{var types=emval_lookupTypes(argCount,argTypes);var retType=types.shift();argCount--;var functionBody=\`return function (obj, func, destructorsRef, args) {\\n\`;var offset=0;var argsList=[];if(kind===0){argsList.push("obj")}var params=["retType"];var args=[retType];for(var i=0;i<argCount;++i){argsList.push("arg"+i);params.push("argType"+i);args.push(types[i]);functionBody+=\`  var arg\${i} = argType\${i}.readValueFromPointer(args\${offset?"+"+offset:""});\\n\`;offset+=types[i].argPackAdvance}var invoker=kind===1?"new func":"func.call";functionBody+=\`  var rv = \${invoker}(\${argsList.join(", ")});\\n\`;if(!retType.isVoid){params.push("emval_returnValue");args.push(emval_returnValue);functionBody+="  return emval_returnValue(retType, destructorsRef, rv);\\n"}functionBody+="};\\n";params.push(functionBody);var invokerFunction=newFunc(Function,params)(...args);var functionName=\`methodCaller<(\${types.map(t=>t.name).join(", ")}) => \${retType.name}>\`;return emval_addMethodCaller(createNamedFunction(functionName,invokerFunction))};`;

const METHOD_CALLER_REPLACEMENT =
	`var __emval_get_method_caller=(argCount,argTypes,kind)=>{var types=emval_lookupTypes(argCount,argTypes);var retType=types.shift();argCount--;var offsets=new Array(argCount);var offset=0;for(var i=0;i<argCount;++i){offsets[i]=offset;offset+=types[i].argPackAdvance}var invokerFunction=function(obj,func,destructorsRef,args){var argsList=new Array(argCount);for(var i=0;i<argCount;++i){argsList[i]=types[i].readValueFromPointer(args+offsets[i])}var rv=kind===1?reflectConstruct(func,argsList):kind===0?func.apply(obj,argsList):func.apply(argsList[0],argsList.slice(1));if(!retType.isVoid){return emval_returnValue(retType,destructorsRef,rv)}};var functionName=\`methodCaller<(\${types.map(t=>t.name).join(", ")}) => \${retType.name}>\`;return emval_addMethodCaller(createNamedFunction(functionName,invokerFunction))};`;

export function patchOcctNoEval(code) {
	if (!code.includes(CRAFT_INVOKER_TARGET)) {
		throw new Error('occt-import-js patch failed: craftInvokerFunction signature changed');
	}
	if (!code.includes(METHOD_CALLER_TARGET)) {
		throw new Error('occt-import-js patch failed: __emval_get_method_caller signature changed');
	}
	return code
		.replace(CRAFT_INVOKER_TARGET, CRAFT_INVOKER_REPLACEMENT)
		.replace(METHOD_CALLER_TARGET, METHOD_CALLER_REPLACEMENT);
}
