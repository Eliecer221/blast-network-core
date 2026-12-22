const { Blockchain } = require('./index');

describe('emisión del faucet', () => {
    test('acredita el saldo y lo cuenta como emitido', () => {
        const chain = new Blockchain();
        const antes = chain.getTotalEmitted();

        const saldo = chain.mintFromFaucet('0x' + 'ab'.repeat(20), 25);

        expect(saldo).toBe(25);
        expect(chain.getTotalEmitted()).toBe(antes + 25);
        expect(chain.getTotalSupply()).toBe(chain.getTotalEmitted() - chain.getTotalBurned());
    });

    test('rechaza cantidades que no son positivas', () => {
        const chain = new Blockchain();

        expect(() => chain.mintFromFaucet('0x' + 'ab'.repeat(20), 0)).toThrow('Invalid amount');
        expect(() => chain.mintFromFaucet('0x' + 'ab'.repeat(20), -5)).toThrow('Invalid amount');
        expect(() => chain.mintFromFaucet('0x' + 'ab'.repeat(20), 'nada')).toThrow('Invalid amount');
    });

    test('el contador sobrevive a un snapshot', () => {
        const chain = new Blockchain();
        chain.minePendingTransactions('0x' + '11'.repeat(20));
        chain.mintFromFaucet('0x' + 'ab'.repeat(20), 40);

        const copia = new Blockchain();
        expect(copia.restore(JSON.parse(JSON.stringify(chain.snapshot())))).toBe(true);

        expect(copia.faucetEmitted).toBe(40);
        expect(copia.getBalance('0x' + 'ab'.repeat(20))).toBe(40);
        expect(copia.getTotalEmitted()).toBe(chain.getTotalEmitted());
    });
});

describe('las direcciones no distinguen mayúsculas', () => {
    const checksum = '0xb8AE095350e8B141204b4bD61894be08EFed54fc';

    test('el saldo se ve igual en cualquier caja', () => {
        const chain = new Blockchain();
        chain.creditApp(checksum.toLowerCase(), 100);

        expect(chain.getBalance(checksum)).toBe(100);
        expect(chain.getBalance(checksum.toLowerCase())).toBe(100);
        expect(chain.getBalance(checksum.toUpperCase().replace('0X', '0x'))).toBe(100);
    });

    test('acreditar con distinta caja no crea dos cuentas', () => {
        const chain = new Blockchain();
        chain.creditApp(checksum.toLowerCase(), 60);
        chain.creditApp(checksum, 40);

        expect(chain.getBalance(checksum)).toBe(100);
        expect(chain.balances.size).toBe(1);
    });

    test('un snapshot con claves mezcladas se unifica al cargar', () => {
        const chain = new Blockchain();
        chain.minePendingTransactions('0x' + '11'.repeat(20));

        const snapshot = JSON.parse(JSON.stringify(chain.snapshot()));
        snapshot.state.balances = [
            ['0xb8AE095350e8B141204b4bD61894be08EFed54fc', 30],
            ['0xb8ae095350e8b141204b4bd61894be08efed54fc', 20]
        ];
        snapshot.baseHeight = 1;

        const copia = new Blockchain();
        expect(copia.restore(snapshot)).toBe(true);
        expect(copia.getBalance(checksum)).toBe(50);
    });
});
