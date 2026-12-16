"""Read-only evidence extraction for the original Kingsoft Great Race executable.

Requires pefile and capstone. Does not load, execute, register, or modify the
original executable/DLLs. Original binaries and disassembly stay under local/.
The recovered protocol describes DirectPlay4; it is not a browser bridge.
"""
import argparse
import hashlib
import json
import pathlib
import struct

import capstone
import pefile


def analyze(path):
    data = path.read_bytes()
    pe = pefile.PE(data=data)
    base = pe.OPTIONAL_HEADER.ImageBase
    offset = lambda va: pe.get_offset_from_rva(va - base)
    u32 = lambda va: struct.unpack_from('<I', data, offset(va))[0]
    u16 = lambda va: struct.unpack_from('<H', data, offset(va))[0]
    cstr = lambda va: data[offset(va):].split(b'\0')[0].decode('ascii')
    f32 = lambda bits: struct.unpack('<f', struct.pack('<I', bits))[0]
    vb = base + pe.get_rva_from_offset(data.index(b'VB5!'))
    project = u32(vb + 0x30)
    table = u32(project + 4)
    objects = []
    for index in range(u16(table + 0x2a)):
        descriptor = u32(table + 0x30) + index * 0x30
        objects.append({'index': index, 'name': cstr(u32(descriptor + 0x18)),
                        'descriptor_va': hex(descriptor),
                        'object_info_va': hex(u32(descriptor))})
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    md.detail = True

    def instructions(start, end):
        return list(md.disasm(data[offset(start):offset(end)], start))

    def instruction(va, mnemonic=None):
        value = next(md.disasm(data[offset(va):offset(va) + 16], va))
        if mnemonic and value.mnemonic != mnemonic:
            raise ValueError(f'Unexpected instruction at {va:#x}: {value.mnemonic}')
        return value

    # Fail rather than silently applying fixed addresses to another build.
    if pe.FILE_HEADER.Machine != 0x14c or u32(project + 0x20) == 0:
        raise ValueError('Expected the x86 native-code VB6 original build')
    for va, mnemonic in [(0x423d50, 'push'), (0x4222c0, 'mov'),
                         (0x4276a0, 'push'), (0x428f48, 'cmp')]:
        instruction(va, mnemonic)
    if instruction(0x428f48).operands[1].imm != 18:
        raise ValueError('Native idle-loop cadence changed')

    # Constructor initializes ten records {direction:int32, length:byte, pad:3}.
    route = [{'direction': None, 'length_tiles': None} for _ in range(10)]
    registers = {}
    for ins in instructions(0x427922, 0x427990):
        if ins.mnemonic == 'xor' and len(ins.operands) == 2 and ins.operands[0].reg == ins.operands[1].reg:
            registers[ins.operands[0].reg] = 0
        if ins.mnemonic != 'mov' or len(ins.operands) != 2:
            continue
        dst, src = ins.operands
        if dst.type == capstone.x86_const.X86_OP_REG and src.type == capstone.x86_const.X86_OP_IMM:
            registers[dst.reg] = src.imm
        if dst.type != capstone.x86_const.X86_OP_MEM or dst.mem.base != capstone.x86_const.X86_REG_EAX:
            continue
        value = src.imm if src.type == capstone.x86_const.X86_OP_IMM else None
        if src.type == capstone.x86_const.X86_OP_REG:
            alias = {capstone.x86_const.X86_REG_BL: capstone.x86_const.X86_REG_EBX,
                     capstone.x86_const.X86_REG_CL: capstone.x86_const.X86_REG_ECX}
            value = registers.get(alias.get(src.reg, src.reg))
        index, field = divmod(dst.mem.disp, 8)
        if index < len(route) and field in (0, 4):
            route[index]['direction' if field == 0 else 'length_tiles'] = value
    expected = [(0, 4), (2, 4), (0, 2), (2, 6), (0, 3),
                (2, 4), (3, 4), (2, 4), (3, 5), (1, 18)]
    if [(p['direction'], p['length_tiles']) for p in route] != expected:
        raise ValueError(f'Unexpected route writes: {route}')

    byte_length = u32(0x409198 - 4)
    app_guid = data[offset(0x409198):offset(0x409198) + byte_length].decode('utf-16le')
    api_descriptor = 0x40aa5c
    return {
        'schema': 1,
        'artifact': {'path': path.as_posix(), 'size': len(data),
                     'sha256': hashlib.sha256(data).hexdigest(),
                     'machine': 'x86', 'engine': 'VB6 native code',
                     'vb_header_va': hex(vb), 'sub_main_va': hex(u32(vb + 0x2c)),
                     'objects': objects},
        'method': 'Static PE/VB6 metadata and x86 disassembly; no original execution',
        'native_lan': {
            'implementation': 'DirectX7 VB DirectPlay4 COM, two-player session',
            'application_guid': app_guid,
            'host_create_va': '0x42ba90', 'max_players': 2,
            'message_type_6_sender_va': '0x42bec0',
            'message_type_6_fields': ['Int32 type=6', 'Int32 correct-character cursor', 'Single speed'],
            'transport_call': 'DirectPlay4.Send(localDPID, recipient=0, flags=1, message)',
            'synchronization': 'correct-character progress and velocity events; not video streaming or input-frame lockstep',
            'interop_proven': False,
        },
        'clock': {
            'routine_va': '0x428f30', 'api_thunk_va': '0x40aa74',
            'api': cstr(u32(api_descriptor)) + '!' + cstr(u32(api_descriptor + 4)),
            'elapsed_threshold_ms': 18, 'comparison': 'update only when elapsed > 18',
            'earliest_interval_ms': 19, 'catch_up_accumulator': False,
            'behavior': 'last=now; UpdateGame then UpdateScreen; speed is per update',
            'fixed_20ms_web_clock': 'adaptation, not an exact native scheduling guarantee',
        },
        'typing': {
            'keypress_va': '0x423d50', 'correct_increment': 1,
            'comparison': 'next passage character via VB Mid/Asc; wrong char does not advance or accelerate',
            'acceleration_single': f32(0x3ecccccd),
            'speed_cap_test': 'if speed <= maximum then add 0.4; a final increment can overshoot maximum',
            'thief_escape': 'correct-character cursor reaches full passage length',
            'police_passage_end': 'reset character cursor to 0 and continue',
        },
        'movement': {
            'own_update_va': '0x4222c0', 'opponent_update_va': '0x422a80',
            'decay_single_per_update': f32(0x3ccccccd),
            'stop_rule': 'if speed > Single(0.2), subtract Single(0.025); otherwise set speed 0',
            'bike_maximum': f32(0x3fa66666), 'car_maximum': 2.0,
            'mode_codes': {'idle': 0, 'run': 1, 'bike': 2, 'car': 3},
            'mode_rule': 'speed > maximum/2 => selected vehicle; otherwise run if moving, idle if stopped',
            'single_player_ai': 'after first correct key, opponent speed is maximum / 1.5 each update',
            'route_constructor_va': '0x4276a0', 'route': route,
            'tile_length': 32, 'total_scalar_length': 1728,
            'direction_vectors': [[-2, -1], [-2, 1], [2, -1], [2, 1]],
            'corner_rule': 'if segmentDistance > length*32, set distance 0 (discard overshoot), increment segment and wrap',
            'reverse_rule': 'global direction negated; isoDirection=3-old; segmentDistance=length*32-oldDistance',
        },
        'start': {
            'reset_routine_va': '0x41fee0', 'writes_va': '0x4200d1..0x420178',
            'police': {'role': 0, 'segment': 0, 'x': 324.0, 'y': 880.0, 'speed': 0, 'segmentDistance': 0},
            'thief': {'role': 1, 'segment': 1, 'x': 48.0, 'y': 744.0, 'speed': 0, 'segmentDistance': 0},
            'traversal': 1, 'headstart_scalar_units': 128,
            'coordinate_note': 'role sprite anchors differ; native record positions do not share one inferred visual origin',
        },
        'capture': {
            'update_va': '0x426f50', 'result_test_va': '0x4271b5',
            'gap_orientation': 'police minus thief route position along current traversal, subject to native segment-order/wrap guards',
            'win': 'eligible signed gap > 0 and < 24',
            'turn': 'eligible signed gap >= 24 and <= 160 reverses both runners',
            'warning': 'Not absolute/shortest distance. Initial thief headstart is not a positive capture gap.',
        },
        'limitations': [
            'No live original DirectPlay pair was executed or packet-captured.',
            'Browser WebSocket adaptation cannot claim binary DirectPlay interoperability.',
            'Exact full native segment-order/wrap conditional is retained in local disassembly, not simplified to abs distance.',
            'Frame cadence depends on Windows idle-loop scheduling; 19ms is only the earliest eligible interval.',
        ],
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=pathlib.Path, default=pathlib.Path('local/great-race/original/TypeGame.exe'))
    parser.add_argument('--output', type=pathlib.Path, default=pathlib.Path('local/evidence/great-race-native-analysis.json'))
    args = parser.parse_args()
    result = analyze(args.exe)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'output': str(args.output), 'sha256': result['artifact']['sha256'],
                      'route_segments': len(result['movement']['route']), 'api': result['clock']['api']}))
