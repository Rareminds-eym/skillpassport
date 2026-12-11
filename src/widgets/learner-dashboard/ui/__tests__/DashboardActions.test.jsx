import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import { transformSync } from '@babel/core';
import transformJSX from '@babel/plugin-transform-react-jsx';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import RecommendationProfilePrompt, { RecommendationReadinessGate } from '../RecommendationProfilePrompt';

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
const openEditor = new Function('React', 'location', 'isViewingOthersProfile', 'setActiveModal', 'navigate = () => {}', editorEffect);
afterEach(cleanup);

it('starts the existing assessment flow from the Training CTA', () => {
  const navigate = vi.fn();
  const Button = ({ size, ...props }) => <button {...props} />;
  render(assessment(React, Button, navigate));
  fireEvent.click(screen.getByRole('button', { name: 'Start assessment' }));
  expect(navigate).toHaveBeenCalledWith('/learner/assessment/test');
});
it('opens the Skills editor through the profile guidance link', () => {
  const setActiveModal = vi.fn();
  function Editor() {
    const location = useLocation();
    openEditor(React, location, false, setActiveModal, useNavigate());
    return <output>{location.pathname + location.search}</output>;
  }
  render(<MemoryRouter initialEntries={['/learner/dashboard']}><RecommendationProfilePrompt readiness={{ state: 'needs_profile' }} /><Editor /></MemoryRouter>);
  expect(setActiveModal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('link', { name: 'Add a skill' }));
  expect(screen.getByText('/learner/dashboard')).toBeTruthy();
  expect(setActiveModal).toHaveBeenCalledWith('skills');
  setActiveModal.mockClear();
  fireEvent.click(screen.getByRole('link', { name: 'Add a skill' }));
  expect(setActiveModal).toHaveBeenCalledWith('skills');
});

function CurrentRoute() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}
it.each([
  ['FEATURE_ACCESS_DENIED', 403, 'View eligible plans', '/subscription/plans'],
  ['FEATURE_ACCESS_DENIED', 403, 'Browse all opportunities', '/learner/opportunities'],
  ['SUBSCRIPTION_REQUIRED', 403, 'View eligible plans', '/subscription/plans'],
  ['SUBSCRIPTION_SETUP_REQUIRED', 409, 'Contact support', '/contact'],
  ['SUBSCRIPTION_REVIEW_REQUIRED', 409, 'Contact support', '/contact'],
  ['EMAIL_NOT_VERIFIED', 403, 'Verify email', '/verify-email'],
  ['PASSWORD_CHANGE_REQUIRED', 403, 'Change password', '/reset-password?setup=educator'],
  ['UNAUTHORIZED', 401, 'Sign in', '/login'],
])('uses internal routing for %s: %s %s', (code, status, label, target) => {
  render(<MemoryRouter initialEntries={['/learner/dashboard']}><RecommendationReadinessGate error="Action required" errorDetails={{code, status, message:'Action required'}} /><CurrentRoute /></MemoryRouter>);
  fireEvent.click(screen.getByRole('link', { name: label }));
  expect(screen.getByText(target)).toBeTruthy();
});
it('routes to skills inside the application', () => {
  render(<MemoryRouter><RecommendationProfilePrompt readiness={{state:'needs_profile'}} /><CurrentRoute /></MemoryRouter>);
  fireEvent.click(screen.getByRole('link', {name:'Add a skill'}));
  expect(screen.getByText('/learner/dashboard?edit=skills')).toBeTruthy();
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

it('routes education guidance to profile institution settings', () => {
 function Destination() { const location=useLocation(); return <output>{JSON.stringify({path:location.pathname,state:location.state})}</output>; }
 render(<MemoryRouter><RecommendationProfilePrompt readiness={{state:'needs_profile'}} /><Destination /></MemoryRouter>);
 fireEvent.click(screen.getByRole('link',{name:'Review education'}));
 expect(screen.getByText(JSON.stringify({path:'/learner/settings',state:{activeTab:'profile',activeSubTab:'institution'}}))).toBeTruthy();
});
it('redirects the old education deep link to settings without opening a dialog', () => {
 const navigate=vi.fn(),setActiveModal=vi.fn();
 renderHook(()=>openEditor(React,{pathname:'/learner/dashboard',search:'?edit=education'},false,setActiveModal,navigate));
 expect(navigate).toHaveBeenCalledWith('/learner/settings',{replace:true,state:{activeTab:'profile',activeSubTab:'institution'}});
 expect(setActiveModal).not.toHaveBeenCalled();
});
