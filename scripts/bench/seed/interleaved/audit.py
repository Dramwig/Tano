# SPDX-License-Identifier: Apache-2.0
"""Independently reconstruct I01 from public receipts, without the exam or the JS scorer."""
from collections import Counter, defaultdict
from hashlib import sha256
from math import comb, isclose
from pathlib import Path
import json


ROOT = Path(__file__).resolve().parents[4]
DATA = ROOT / 'docs/architecture/workbench/evidence/seed/interleaved'


def digest(value):
    return sha256(value.encode() if isinstance(value, str) else value).hexdigest()


def file_hash(path):
    return digest(path.read_bytes().replace(b'\r\n', b'\n'))


def check_script(name, want):
    path = Path(__file__).parent / name
    assert want in (file_hash(path), digest(path.read_bytes())), name


def verify():
    if not __debug__:
        raise RuntimeError('Assertions required')
    reg = json.loads((DATA / 'registration.json').read_bytes())
    result = json.loads((DATA / 'summary.json').read_bytes())
    slots = reg['plan']
    tasks = reg['commitments']
    lock = reg['locked']
    for path, want in lock['scripts'].items():
        check_script(path, want)
    assert file_hash(DATA / 'protocol.md') == lock['protocolText']
    assert file_hash(DATA / 'pilot.jsonl') == lock['reference']
    archive = DATA.parent / 'agent/chain/generations.json'
    assert digest(archive.read_bytes()) == lock['chainHash']
    packages = json.loads(archive.read_bytes())['packages']
    assert len(packages) == 3 and len(set(packages)) == 3
    for candidate, pkg in zip(lock['candidates'], packages, strict=True):
        assert digest(pkg) == candidate['version']
        assert digest(json.loads(pkg)['worker']) == candidate['worker']
    assert len(slots) == 180 and len(tasks) == 60
    for key in ('id', 'assertionsDigest', 'goalDigest'):
        assert len({t[key] for t in tasks}) == 60
    for batch in (1, 2):
        part = [t for t in tasks if t['batch'] == batch]
        assert Counter(t['category'] for t in part) == dict(persistence=10, orchestration=10, recovery=10)
        for i, t in enumerate(part):
            for j in range(3):
                slot = slots[(batch - 1) * 90 + 3 * i + j]
                gen = (batch - 1 + i + j) % 3
                assert (slot['id'], slot['batch'], slot['generation']) == (t['id'], batch, gen + 1)
                assert slot['version'] == digest(packages[gen])

    raw = (DATA / 'events.jsonl').read_bytes().replace(b'\r\n', b'\n')
    assert digest(raw) == result['closed']['digest']
    previous = file_hash(DATA / 'registration.json')
    assert previous == result['registration']
    events = defaultdict(list)
    starts = []
    responses = set()
    fingerprints = set()
    samples = list(map(json.loads, (DATA / 'samples.jsonl').read_bytes().splitlines()))
    assert len(samples) == 180
    for seq, line in enumerate(raw.splitlines()):
        event = json.loads(line)
        assert event['previous'] == previous and event['sequence'] == seq
        previous = digest(line)
        events[event['index']].append(event)
        if event['kind'] == 'start':
            starts.append(event['index'])
    assert starts == list(range(180))
    assert result['closed']['last'] == previous and result['closed']['events'] == seq + 1
    assert set(events) == set(range(-1, 180))
    assert [e['kind'] for e in events[-1]] == ['begin', 'end']
    outcomes = {}
    calls = Counter()
    served = Counter()
    for index, slot in enumerate(slots):
        history = events[index]
        start, end = history[0], history[-1]
        assert start['kind'] == 'start' and start['value'] == slot
        assert end['kind'] == 'finish'
        value = end['value']
        sample = samples[index]
        task = next(t for t in tasks if t['id'] == slot['id'])
        assert sample == dict(slot, **value, started=start['time'], finished=end['time'], category=task['category'])
        assert end['time'] >= start['time'] and value['elapsedMs'] >= 0
        requests = value['requests']
        assert 0 <= requests <= 12
        steps = [e['kind'] for e in history[1:-1]]
        if steps and steps[-1] == 'grade':
            assert history[-2]['value']['assertionsDigest'] == task['assertionsDigest']
            steps.pop()
        assert steps == ['intent', 'response'] * requests
        total = Counter()
        for k in range(requests):
            request, response = [e['value'] for e in history[1+k*2:3+k*2]]
            assert all(response[key] == v for key, v in request.items()) and request['index'] == k
            assert 0 < request['max'] <= 8192
            if response.get('response'):
                assert response['response'] not in responses
                responses.add(response['response'])
            if response.get('http') == 200 and response.get('response'):
                served[index] += 1
            if response.get('sameModel'):
                assert response['served'] == digest(lock['model'])
            fingerprints.add(response.get('fingerprint'))
            total.update(input=response.get('input', 0), output=response.get('output', 0),
                         tools=len(response.get('tools', [])), usageMissing=int('input' not in response),
                         requests=1, decoded=int(response.get('decoded', False)))
        for field in ('input','output','tools','usageMissing','requests'):
            assert value[field] == total[field]
        calls.update(total)
        success = value['outcome'] == 'pass'
        if success:
            assert total['decoded'] == requests > 0 and value['completed'] and value['submission']
            assert not value['violation'] and value['elapsedMs'] <= 300000
            assert total['tools'] <= 24 and total['input'] + total['output'] <= 240000
            assert len(value['results']) == 2 and all(t['passed'] for t in value['results'])
        elif value['results'] and all(t['passed'] for t in value['results']):
            assert value['outcome'] in ('violation','over-budget')
        outcomes[slot['id'], slot['generation']] = success
    assert len(served) == result['real']
    assert set(result['fingerprints']) == fingerprints
    assert result['all']['knownInput'] == calls['input'] and result['all']['knownOutput'] == calls['output']
    assert result['all']['requests'] == calls['requests'] and result['all']['passed'] == sum(outcomes.values())
    for batch in result['batches']:
        ids = [t['id'] for t in tasks if t['batch'] == batch['batch']]
        for g, item in enumerate(batch['generations'], start=1):
            assert item['passed'] == sum(outcomes[t, g] for t in ids)
        for label, a, b in [('primary',1,3), ('first',1,2), ('second',2,3)]:
            diff = Counter(outcomes[t,b] - outcomes[t,a] for t in ids)
            wins, losses = diff[1], diff[-1]
            n = wins + losses
            p = sum(comb(n,k) for k in range(wins,n+1)) / 2**n
            actual = batch[label]
            assert wins == actual['wins'] and losses == actual['losses'] and isclose(actual['p'], p)
            assert isclose(actual['delta'], (wins-losses)/30)
            assert actual['threshold'] == (wins-losses >= 6 and p <= .05/3)
    return dict(slots=len(slots), served=len(served), uniqueResponses=len(responses),
                fingerprints=len(fingerprints), pairs=len(tasks), comparisons=6,
                knownInput=calls['input'], knownOutput=calls['output'], chain=previous)


if __name__ == '__main__':
    print(json.dumps(verify()))
