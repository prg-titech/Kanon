const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const source = process.env.KANON_JS_DIR || path.resolve(__dirname, '../src/js');
const baseSource = process.env.KANON_BASE_JS_DIR || source;

// Render actual Traverse snapshots. Arrays retain their object identity while
// bindings, contents, and the displayed checkpoint can change independently.
function harness(specs, options = {}) {
    const app = { Context: { StoredGraph: {}, SnapshotContext: { contextSensitiveID: 'main-call1' } } };
    const ctx = vm.createContext({ window: {}, __$__: app, console,
        setInterval() { return 1; }, clearInterval() {} });
    for (const file of ['object2graph/graph.js', 'object2graph/traverse.js']) {
        vm.runInContext(fs.readFileSync(path.join(baseSource, file), 'utf8'), ctx);
    }
    vm.runInContext(fs.readFileSync(path.join(source, 'variable-history-view.js'), 'utf8')
        .replace(/^window\.\w+\.init\(\);$/gm, ''), ctx);
    vm.runInContext(`
        Object.setProperty = (object, key, value) => Object.defineProperty(object, key, { value });
        class Node { constructor(id) { Object.setProperty(this, '__id', id); } }
        var nodes = Object.fromEntries(['A','B','C','D','E','F','G','H'].map(id => [id,new Node(id)]));
        var arrays = Object.fromEntries(['start','goal','one','two'].map(id => {
            const array = []; Object.setProperty(array,'__id','arr-' + id); return [id,array];
        }));
        function capture(spec,time) {
            for (const [id, contents] of Object.entries(spec.contents || {})) {
                arrays[id].splice(0,arrays[id].length,...contents.map(id => nodes[id]));
            }
            const variables = {};
            for (const [name,binding] of Object.entries(spec.bindings)) {
                variables[name] = binding === null ? null :
                    typeof binding === 'object' ? nodes[binding.node] : arrays[binding];
            }
            return __$__.Traverse.traverse([...Object.values(nodes),...Object.values(arrays)],variables,time);
        }
    `, ctx);
    const view = ctx.window.VariableHistoryView;
    const selectedEntries = options.selectedEntries || [{ name:'queue', paletteKey:'pink', layerRole:'main-fill' }];
    const snapshots = specs.map((spec,i) => ({cpID:String(i+1),contextID:'main-call1',timeCounter:i+1,g:ctx.capture(spec,i+1)}));
    let current;
    function show(index) {
        current = snapshots[index];
        app.Context.SnapshotContext = {cpID:current.cpID,contextSensitiveID:current.contextID};
    }
    view.collectSnapshotsForCurrentTarget = () => snapshots;
    view.getCurrentTimeCounter = () => current.timeCounter;
    view.getCurrentStoredGraph = () => current.g;
    view.getActiveRingSelectionEntries = () => selectedEntries;
    view.getHistoryGroupKey = () => 'main-call1';
    const settings = ctx.window.VariableHistoryOptions;
    Object.assign(settings,{displayMode:'variable',gradientMode:options.gradientMode || 'stack',stackShadeMode:'tailDark',fadeMode:'all'});
    show(snapshots.length-1);
    function render(nodeId='C') {
        const ringResult = view.buildObjectRingEventList({objectNodeId:nodeId,selectedEntries});
        const {ageMap} = view.buildGlobalObjectRingAgeMap({selectedEntries});
        const graph = {nodes:[{id:nodeId,label:'Node',x:100,y:200}],edges:[]};
        view.paintObjectRingEvents(graph,ringResult,{ageMap});
        return {base:graph.nodes.find(node=>node.id===nodeId),rings:graph.nodes.filter(node=>node.vhObjectRing),ringResult};
    }
    return {view,settings,show,render,snapshots};
}

const selectedRoles = [{name:'active',paletteKey:'pink',layerRole:'main-fill'},
    {name:'passive',paletteKey:'green',layerRole:'main-fill'}];
const twoExchanges = [
    {contents:{start:['B','C'],goal:['F','G']},bindings:{active:'start',passive:'goal'}},
    {bindings:{active:'goal',passive:'goal'}},
    {bindings:{active:'goal',passive:'start'}},
    {bindings:{active:'start',passive:'start'}},
    {bindings:{active:'start',passive:'goal'}}
];

function assertSinglePaint(h,node,palette,indexAge) {
    const result = h.render(node);
    assert.equal(result.rings.length,0,node + ' has no historical binding ring');
    assert.equal(result.base.vhObjectBasePaint.paletteKey,palette);
    assert.equal(result.base.color.background,h.view.getPalette(palette)[indexAge].background);
}

test('Two completed exchanges return B/C to a single pink layer with their current index shades', () => {
    const h = harness(twoExchanges,{selectedEntries:selectedRoles});
    assertSinglePaint(h,'B','pink',1);
    assertSinglePaint(h,'C','pink',0);
    assertSinglePaint(h,'F','green',1);
    assertSinglePaint(h,'G','green',0);
});

test('The intermediate assignment still displays both current aliases in different colors', () => {
    const h = harness(twoExchanges,{selectedEntries:selectedRoles});
    for (const [checkpoint,node] of [[1,'G'],[3,'C']]) {
        h.show(checkpoint);
        const result = h.render(node);
        assert.equal(result.rings.length,1);
        assert.deepEqual([result.base.vhObjectBasePaint.paletteKey,...result.rings.map(n=>n.vhObjectRing.paletteKey)].sort(),['green','pink']);
    }
});

test('Different arrays containing the same nodes are distinct bindings, including a return to the first array', () => {
    const h = harness([
        {contents:{one:['B','C'],two:['B','C']},bindings:{queue:'one'}},
        {bindings:{queue:'two'}},
        {bindings:{queue:'one'}}
    ]);
    for (const index of [0,1,2]) {
        h.show(index);
        assertSinglePaint(h,'B','pink',1);
        assertSinglePaint(h,'C','pink',0);
    }
});

for (const [description,bindings] of [['null',{queue:null}],['scalar',{queue:{node:'D'}}],['absent',{}]]) {
    test(description + ' between references to the same array ends its previous binding', () => {
        const h = harness([
            {contents:{one:['C']},bindings:{queue:'one'}},
            {bindings},
            {bindings:{queue:'one'}}
        ]);
        assertSinglePaint(h,'C','pink',0);
    });
}

test('An empty array does not end its binding: removing and reinserting C retains the occurrence history', () => {
    const h = harness([
        {contents:{one:['C']},bindings:{queue:'one'}},
        {contents:{one:[]},bindings:{queue:'one'}},
        {contents:{one:['C']},bindings:{queue:'one'}}
    ]);
    const result = h.render('C');
    assert.equal(result.rings.length,1);
    assert.equal(result.base.vhObjectBasePaint.timeCounter,3);
    assert.equal(result.rings[0].vhObjectRing.timeCounter,1);
});

test('Removing and reinserting an element in a nonempty array also retains its history', () => {
    const h = harness([
        {contents:{one:['C','D']},bindings:{queue:'one'}},
        {contents:{one:['D']},bindings:{queue:'one'}},
        {contents:{one:['D','C']},bindings:{queue:'one'}}
    ]);
    const result = h.render('C');
    assert.equal(result.rings.length,1);
    assert.equal(result.base.vhObjectBasePaint.accessLabel,'queue[1]');
});

test('Actual duplicate array slots still produce two separate index shades after rebinding', () => {
    const h = harness([
        {contents:{one:['C','D','C'],two:['E']},bindings:{queue:'one'}},
        {bindings:{queue:'two'}},
        {bindings:{queue:'one'}}
    ]);
    const result = h.render('C');
    assert.equal(result.rings.length,1);
    assert.equal(result.base.vhObjectBasePaint.accessLabel,'queue[2]');
    assert.equal(result.base.color.background,h.view.getPalette('pink')[0].background);
    assert.equal(result.rings[0].vhObjectRing.accessLabel,'queue[0]');
    assert.equal(result.rings[0].color.background,h.view.getPalette('pink')[2].background);
});

test('Time keeps all binding episodes while switching modes or moving backward is repeatable', () => {
    const h = harness([
        {contents:{one:['C'],two:['D']},bindings:{queue:'one'}},
        {bindings:{queue:'two'}},
        {bindings:{queue:'one'}}
    ]);
    assertSinglePaint(h,'C','pink',0);
    h.settings.gradientMode='time';
    let result = h.render('C');
    assert.equal(result.ringResult.events.length,2);
    assert.equal(result.rings.length,1);
    h.show(0);
    assert.equal(h.render('C').rings.length,0);
    h.show(2);
    assert.equal(h.render('C').rings.length,1);
    h.settings.gradientMode='stack';
    assertSinglePaint(h,'C','pink',0);
    h.show(0);
    assertSinglePaint(h,'C','pink',0);
    h.show(2);
    assertSinglePaint(h,'C','pink',0);
    // Rendering and mode changes must not mutate the underlying event history.
    const rawEvents = h.view.buildObjectVariableHistory('C').eventRows.filter(r=>r.variableName==='queue');
    assert.equal(rawEvents.length,2);
});

test('Combined display retains every index, ignores unchanged steps and never reads future steps', () => {
    const h = harness([['A'], ['A'], ['A','B'], ['A','B','A'], ['B'], []].map(one =>
        ({ contents: {one}, bindings: {queue: 'one'} })));
    const rows = () => h.view.getComparisonRows(h.view.getCurrentStoredGraph());
    h.show(3);
    assert.equal(rows().length, 0);
    Object.assign(h.settings, {combined:true, gradientMode:'time'});
    const positions = rows()[0];
    assert.deepEqual([...positions.marks.get('A')], [0, 2]);
    assert.deepEqual([...positions.marks.get('B')], [1]);
    h.settings.gradientMode = 'stack';
    const periods = rows()[0];
    assert.equal(periods.length, 3);
    assert.deepEqual([...periods.marks.get('A')], [0, 1, 2]);
    assert.deepEqual([...periods.marks.get('B')], [1, 2]);
    assert.equal(periods.members.length, 0);
    h.show(5);
    assert.deepEqual(Array.from(rows()[0].members, m => [m.nodeId, m.age]), [['B',1], ['A',2]]);
    h.show(4);
    assert.deepEqual(Array.from(rows()[0].members, m => m.nodeId), ['A']);
    h.show(3);
    assert.equal(rows()[0].members.length, 0);
});

test('Time marks retain gaps, while returning nodes leave the list of removed nodes', () => {
    const h = harness([['A'], [], ['A'], ['B'], ['C'], ['D'], ['E'], []].map(one =>
        ({ contents: {one}, bindings: {queue:'one'} })));
    h.settings.combined = true;
    const row = () => h.view.getComparisonRows(h.view.getCurrentStoredGraph())[0];
    h.show(2);
    assert.deepEqual([...row().marks.get('A')], [0, 2]);
    assert.equal(row().members.length, 0);
    h.show(7);
    assert.equal(row().members.length, 5);
    h.settings.fadeMode = 'recent5';
    assert.deepEqual(Array.from(row().members, m => m.nodeId), ['E','D','C','B']);
    assert.equal(row().marks.has('A'), false);
});

test('Shared arrays merge index rows but preserve the history of each variable', () => {
    const h = harness(twoExchanges, {selectedEntries:selectedRoles});
    h.show(1);
    h.settings.combined = true;
    const rows = () => h.view.getComparisonRows(h.view.getCurrentStoredGraph());
    assert.equal(rows().length, 2);
    assert.equal(rows()[0].members.length, 2);
    assert.equal(rows()[1].members.length, 0);
    h.settings.gradientMode = 'time';
    assert.equal(rows().length, 1);
    assert.deepEqual([...rows()[0].names], ['active','passive']);
});

test('Changing the gradient or the secondary display keeps the prepared animation key', () => {
    const {settings} = harness(twoExchanges, {selectedEntries:selectedRoles});
    const key = settings.getAnimationOptionKey();
    for (const gradientMode of ['time', 'stack']) {
        for (const secondaryView of ['arrows', 'ticks', 'linked']) {
            Object.assign(settings, {combined:true, gradientMode, secondaryView});
            assert.equal(settings.getAnimationOptionKey(), key);
        }
    }
    settings.displayMode = 'object';
    assert.notEqual(settings.getAnimationOptionKey(), key);
});
