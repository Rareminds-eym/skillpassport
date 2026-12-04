import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import { transformSync } from '@babel/core';
import transformJSX from '@babel/plugin-transform-react-jsx';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RecommendationProfilePrompt from '../RecommendationProfilePrompt';

// Exercise the actual dashboard actions without its unrelated providers.
const source = readFileSync(resolve('src/pages/learner/Dashboard.jsx'), 'utf8');
const traverse = traverseModule.default || traverseModule;
let assessmentButton;
let editorEffect;
traverse(parse(source, { sourceType: 'module', plugins: ['jsx'] }), {
  JSXElement(path) {
    if (path.node.openingElement.name.name !== 'Button') return;
    if (!path.node.children.some(child => child.type === 'JSXText' && child.value.trim() === 'Start assessment')) return;
    assessmentButton = source.slice(path.node.start, path.node.end);
  },
  CallExpression(path) {
    if (path.node.callee.type !== 'MemberExpression' || path.node.callee.property.name !== 'useEffect') return;
    const text = source.slice(path.node.start, path.node.end);
    if (text.includes("get('edit')")) editorEffect = text;
  },
});
if (!assessmentButton || !editorEffect) throw new Error('Dashboard recovery actions missing');
const buttonCode = transformSync(`module.exports = (${assessmentButton});`, { configFile: false, babelrc: false, plugins: [transformJSX] }).code;
const assessment = new Function('React', 'Button', 'navigate', `const module={exports:null}; ${buttonCode}; return module.exports;`);
const openEditor = new Function('React', 'location', 'isViewingOthersProfile', 'setActiveModal', editorEffect);
afterEach(cleanup);

it('starts the existing assessment flow from the Training CTA', () => {
  const navigate = vi.fn();
  const Button = ({ size, ...props }) => <button {...props} />;
  render(assessment(React, Button, navigate));
  fireEvent.click(screen.getByRole('button', { name: 'Start assessment' }));
  expect(navigate).toHaveBeenCalledWith('/learner/assessment/test');
});
it('opens the Education editor through the profile guidance link', () => {
  render(<RecommendationProfilePrompt readiness={{ state: 'needs_profile' }} />);
  const href = screen.getByRole('link', { name: 'Review education' }).getAttribute('href');
  const target = new URL(href, 'https://fixture.invalid');
  expect(target.pathname).toBe('/learner/dashboard');
  const setActiveModal = vi.fn();
  renderHook(() => openEditor(React, { search: target.search }, false, setActiveModal));
  expect(setActiveModal).toHaveBeenCalledWith('education');
});
it('does not open a private editor when viewing another profile', () => {
  const setActiveModal = vi.fn();
  renderHook(() => openEditor(React, { search: '?edit=education' }, true, setActiveModal));
  expect(setActiveModal).not.toHaveBeenCalled();
});
it('ignores unsupported editor requests', () => {
  const setActiveModal = vi.fn();
  renderHook(() => openEditor(React, { search: '?edit=unknown' }, false, setActiveModal));
  expect(setActiveModal).not.toHaveBeenCalled();
});
