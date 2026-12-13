"""Source-only inventory. Never imports application modules or issues authority."""
import argparse
import ast
import hashlib
import json
from pathlib import Path

MODULES = {'core.llm', 'core.llm_service', 'core.deepseek'}
FUNCTIONS = {'chat_text', 'chat_vision', 'chat_with_history', 'chat_tool_turn', 'chat_readonly_turn', 'list_models', '_post'}


def inspect_sources(sources):
    references, transports, exports, dynamic, files, errors = [], [], [], [], [], []
    for path, raw in sorted(sources.items()):
        files.append(dict(path=path, sha256=hashlib.sha256(raw).hexdigest()))
        try:tree = ast.parse(raw.decode('utf-8-sig'), filename=path)
        except (SyntaxError, UnicodeError):
            errors.append(dict(path=path, code='source_unreadable')); continue
        aliases, clients = {}, set()
        package = path.removesuffix('.py').split('/')[1:-1]
        for n in ast.walk(tree):
            if isinstance(n, ast.Import):
                for a in n.names:aliases[a.asname or a.name.split('.')[0]] = a.name if a.asname else a.name.split('.')[0]
            if isinstance(n, ast.ImportFrom):
                base = '.'.join(package[:len(package)-n.level+1] + ([n.module] if n.module else [])) if n.level else n.module or ''
                for a in n.names:
                    target = base + '.' + a.name
                    aliases[a.asname or a.name] = target
                    if base in MODULES and a.name in FUNCTIONS:
                        exports.append(dict(path=path, line=n.lineno, name=a.asname or a.name, target=target))
        def resolve(n):
            if isinstance(n, ast.Name):return aliases.get(n.id, n.id)
            if isinstance(n, ast.Attribute):return resolve(n.value)+'.'+n.attr
            return ''
        # Static HTTP client names, not a runtime points-to or billing proof.
        for n in ast.walk(tree):
            if isinstance(n, (ast.With, ast.AsyncWith)):
                for item in n.items:
                    c = item.context_expr
                    if isinstance(c, ast.Call) and resolve(c.func) == 'httpx.AsyncClient' and isinstance(item.optional_vars, ast.Name):
                        clients.add(item.optional_vars.id)
            if isinstance(n, ast.Assign) and isinstance(n.value, ast.Call) and resolve(n.value.func) == 'httpx.AsyncClient':
                clients.update(t.id for t in n.targets if isinstance(t, ast.Name))
        class Visitor(ast.NodeVisitor):
            def __init__(self):self.scope = []
            def visit_FunctionDef(self, n):
                self.scope.append(n.name); self.generic_visit(n); self.scope.pop()
            visit_AsyncFunctionDef = visit_FunctionDef
            visit_ClassDef = visit_FunctionDef
            def visit_Call(self, n):
                name = resolve(n.func)
                row = dict(path=path, line=n.lineno, scope='.'.join(self.scope), target=name)
                if name.rpartition('.')[0] in MODULES and name.rpartition('.')[2] in FUNCTIONS:
                    references.append(row | dict(kind='call'))
                if (isinstance(n.func, ast.Attribute) and isinstance(n.func.value, ast.Name)
                        and n.func.value.id in clients and n.func.attr in {'post','stream','get','request'}):
                    transports.append(row | dict(method=n.func.attr))
                if (name in {'model_call','call_model','self._model_call'}
                        or path == 'engine/core/owned_draft_service.py' and name == 'self.call'):
                    dynamic.append(row | dict(kind='injected_or_dynamic_call'))
                self.generic_visit(n)
            def visit_Attribute(self, n):
                name = resolve(n)
                if name.rpartition('.')[0] in MODULES and name.rpartition('.')[2] in FUNCTIONS:
                    # Includes partial()/assignment injection; not an extra send.
                    if not any(r['path'] == path and r['line'] == n.lineno and r['target'] == name for r in references):
                        references.append(dict(path=path, line=n.lineno, scope='.'.join(self.scope), target=name, kind='reference'))
                self.generic_visit(n)
        Visitor().visit(tree)
    return dict(schema='llm-static-participants-v1', decision='blocked', runtimeAuthorizationIssued=False,
        productionReady=False, globalHardLimitGuaranteed=False, realApiCalls=0,
        coverage='static Python imports/references and named httpx clients only; not runtime exhaustive',
        limitations=['alias shadowing or reassignment not proven', 'injected/dynamic or external processes not enumerated',
            'same account, provider billing pool, active settings and credentials not inspected',
            'HTTP transport presence does not prove LLM billing or route reachability'],
        sources=files, sourceErrors=errors, references=references, functionImports=exports,
        transports=transports, dynamicCalls=dynamic)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()  # no user directory, model, credential or enabled option
    root = Path(__file__).resolve().parent.parent
    sources = {p.relative_to(root).as_posix():p.read_bytes() for directory in ('engine/core','engine/plugins')
        for p in (root/directory).glob('*.py') if not p.name.startswith('test')}
    result = inspect_sources(sources)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if result['sourceErrors'] else 0  # success of inventory, NOT production approval


if __name__ == '__main__':raise SystemExit(main())
