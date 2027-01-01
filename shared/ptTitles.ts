// Títulos oficiais brasileiros conhecidos. Não é tradução literal: só
// entra nome de lançamento no Brasil que difere do original. O título
// original continua guardado em rawTitle/posterSearchTitle para buscar
// na fonte em português e inglês.
const OFFICIAL_PT: Record<string, string> = {
  'home alone': 'Esqueceram de Mim',
  'home alone 2 lost in new york': 'Esqueceram de Mim 2: Perdido em Nova York',
  'home alone 3': 'Esqueceram de Mim 3',
  'home alone 4 taking back the house': 'Esqueceram de Mim 4',
  'home alone the holiday heist': 'Esqueceram de Mim 5: Sozinho no Natal',
  'home sweet home alone': 'Esqueceram de Mim no Lar, Doce Lar',
  'wednesday': 'Wandinha',
  'house of the dragon': 'A Casa do Dragão',
  'squid game': 'Round 6',
  'money heist': 'La Casa de Papel',
  'the super mario bros movie': 'Super Mario Bros. O Filme',
  'the wild robot': 'Robô Selvagem',
  'beetlejuice beetlejuice': 'Os Fantasmas Ainda se Divertem',
  'kingdom of the planet of the apes': 'Planeta dos Macacos: O Reinado',
  'furiosa a mad max saga': 'Furiosa: Uma Saga Mad Max',
  'mufasa the lion king': 'Mufasa: O Rei Leão',
  'the lion king': 'O Rei Leão',
  'beauty and the beast': 'A Bela e a Fera',
  'the little mermaid': 'A Pequena Sereia',
  'snow white': 'Branca de Neve',
  'sleeping beauty': 'A Bela Adormecida',
  'cinderella': 'Cinderela',
  'the jungle book': 'Mogli: O Menino Lobo',
  'finding nemo': 'Procurando Nemo',
  'finding dory': 'Procurando Dory',
  'inside out': 'Divertida Mente',
  'inside out 2': 'Divertida Mente 2',
  'the incredibles': 'Os Incríveis',
  'incredibles 2': 'Os Incríveis 2',
  'monsters inc': 'Monstros S.A.',
  'monsters university': 'Universidade Monstros',
  'toy story': 'Toy Story',
  'a bugs life': 'Vida de Inseto',
  'ratatouille': 'Ratatouille',
  'up': 'Up: Altas Aventuras',
  'brave': 'Valente',
  'tangled': 'Enrolados',
  'frozen': 'Frozen: Uma Aventura Congelante',
  'frozen ii': 'Frozen 2',
  'frozen 2': 'Frozen 2',
  'zootopia': 'Zootopia: Essa Cidade é o Bicho',
  'big hero 6': 'Operação Big Hero',
  'wreck it ralph': 'Detona Ralph',
  'ralph breaks the internet': 'WiFi Ralph: Quebrando a Internet',
  'the princess and the frog': 'A Princesa e o Sapo',
  'encanto': 'Encanto',
  'coco': 'Viva: A Vida é uma Festa',
  'soul': 'Soul',
  'luca': 'Luca',
  'turning red': 'Red: Crescer é uma Fera',
  'elemental': 'Elementos',
  'wish': 'Wish: O Poder dos Desejos',
  'shrek': 'Shrek',
  'puss in boots': 'Gato de Botas',
  'puss in boots the last wish': 'Gato de Botas 2: O Último Pedido',
  'how to train your dragon': 'Como Treinar o Seu Dragão',
  'how to train your dragon 2': 'Como Treinar o Seu Dragão 2',
  'how to train your dragon the hidden world': 'Como Treinar o Seu Dragão 3',
  'despicable me': 'Meu Malvado Favorito',
  'despicable me 2': 'Meu Malvado Favorito 2',
  'despicable me 3': 'Meu Malvado Favorito 3',
  'despicable me 4': 'Meu Malvado Favorito 4',
  'the secret life of pets': 'Pets: A Vida Secreta dos Bichos',
  'the secret life of pets 2': 'Pets: A Vida Secreta dos Bichos 2',
  'sing': 'Sing: Quem Canta Seus Males Espanta',
  'sing 2': 'Sing 2',
  'the bad guys': 'Os Caras Malvados',
  'migration': 'Patos!',
  'dune': 'Duna',
  'dune part two': 'Duna: Parte Dois',
  'dune part three': 'Duna: Parte Três',
  'the batman': 'The Batman',
  'joker': 'Coringa',
  'aquaman': 'Aquaman',
  'wonder woman': 'Mulher-Maravilha',
  'justice league': 'Liga da Justiça',
  'man of steel': 'O Homem de Aço',
  'batman v superman dawn of justice': 'Batman vs Superman: A Origem da Justiça',
  'suicide squad': 'Esquadrão Suicida',
  'the suicide squad': 'O Esquadrão Suicida',
  'birds of prey': 'Aves de Rapina',
  'shazam': 'Shazam!',
  'black adam': 'Adão Negro',
  'the flash': 'The Flash',
  'blue beetle': 'Besouro Azul',
  'iron man': 'Homem de Ferro',
  'iron man 2': 'Homem de Ferro 2',
  'iron man 3': 'Homem de Ferro 3',
  'the incredible hulk': 'O Incrível Hulk',
  'thor': 'Thor',
  'thor the dark world': 'Thor: O Mundo Sombrio',
  'thor ragnarok': 'Thor: Ragnarok',
  'thor love and thunder': 'Thor: Amor e Trovão',
  'captain america the first avenger': 'Capitão América: O Primeiro Vingador',
  'captain america the winter soldier': 'Capitão América 2: O Soldado Invernal',
  'captain america civil war': 'Capitão América: Guerra Civil',
  'captain america brave new world': 'Capitão América: Admirável Mundo Novo',
  'the avengers': 'Os Vingadores',
  'avengers age of ultron': 'Vingadores: Era de Ultron',
  'avengers infinity war': 'Vingadores: Guerra Infinita',
  'avengers endgame': 'Vingadores: Ultimato',
  'guardians of the galaxy': 'Guardiões da Galáxia',
  'guardians of the galaxy vol 2': 'Guardiões da Galáxia Vol. 2',
  'guardians of the galaxy vol 3': 'Guardiões da Galáxia Vol. 3',
  'ant man': 'Homem-Formiga',
  'ant man and the wasp': 'Homem-Formiga e a Vespa',
  'ant man and the wasp quantumania': 'Homem-Formiga e a Vespa: Quantumania',
  'doctor strange': 'Doutor Estranho',
  'doctor strange in the multiverse of madness': 'Doutor Estranho no Multiverso da Loucura',
  'black panther': 'Pantera Negra',
  'black panther wakanda forever': 'Pantera Negra: Wakanda para Sempre',
  'spider man homecoming': 'Homem-Aranha: De Volta ao Lar',
  'spider man far from home': 'Homem-Aranha: Longe de Casa',
  'spider man no way home': 'Homem-Aranha: Sem Volta para Casa',
  'spider man into the spider verse': 'Homem-Aranha no Aranhaverso',
  'spider man across the spider verse': 'Homem-Aranha: Através do Aranhaverso',
  'venom': 'Venom',
  'venom let there be carnage': 'Venom: Tempo de Carnificina',
  'venom the last dance': 'Venom: A Última Rodada',
  'deadpool': 'Deadpool',
  'deadpool 2': 'Deadpool 2',
  'deadpool wolverine': 'Deadpool & Wolverine',
  'x men': 'X-Men: O Filme',
  'logan': 'Logan',
  'the wolverine': 'Wolverine: Imortal',
  'eternal sunshine of the spotless mind': 'Brilho Eterno de uma Mente sem Lembranças',
  'the shawshank redemption': 'Um Sonho de Liberdade',
  'the godfather': 'O Poderoso Chefão',
  'the godfather part ii': 'O Poderoso Chefão II',
  'the dark knight': 'Batman: O Cavaleiro das Trevas',
  'the dark knight rises': 'Batman: O Cavaleiro das Trevas Ressurge',
  'batman begins': 'Batman Begins',
  'inception': 'A Origem',
  'interstellar': 'Interestelar',
  'the prestige': 'O Grande Truque',
  'shutter island': 'Ilha do Medo',
  'the wolf of wall street': 'O Lobo de Wall Street',
  'the social network': 'A Rede Social',
  'gone girl': 'Garota Exemplar',
  'the silence of the lambs': 'O Silêncio dos Inocentes',
  'se7en': 'Seven: Os Sete Crimes Capitais',
  'fight club': 'Clube da Luta',
  'pulp fiction': 'Pulp Fiction: Tempo de Violência',
  'forrest gump': 'Forrest Gump: O Contador de Histórias',
  'the green mile': 'À Espera de um Milagre',
  'saving private ryan': 'O Resgate do Soldado Ryan',
  'gladiator': 'Gladiador',
  'gladiator ii': 'Gladiador II',
  'titanic': 'Titanic',
  'avatar': 'Avatar',
  'avatar the way of water': 'Avatar: O Caminho da Água',
  'avatar fire and ash': 'Avatar: Fogo e Cinzas',
  'jurassic park': 'Jurassic Park: O Parque dos Dinossauros',
  'jurassic world': 'Jurassic World: O Mundo dos Dinossauros',
  'jurassic world fallen kingdom': 'Jurassic World: Reino Ameaçado',
  'jurassic world dominion': 'Jurassic World: Domínio',
  'jurassic world rebirth': 'Jurassic World: Recomeço',
  'the hunger games': 'Jogos Vorazes',
  'the hunger games catching fire': 'Jogos Vorazes: Em Chamas',
  'the hunger games mockingjay part 1': 'Jogos Vorazes: A Esperança - Parte 1',
  'the hunger games mockingjay part 2': 'Jogos Vorazes: A Esperança - O Final',
  'the hunger games the ballad of songbirds snakes': 'Jogos Vorazes: A Cantiga dos Pássaros e das Serpentes',
  'harry potter and the philosophers stone': 'Harry Potter e a Pedra Filosofal',
  'harry potter and the sorcerers stone': 'Harry Potter e a Pedra Filosofal',
  'harry potter and the chamber of secrets': 'Harry Potter e a Câmara Secreta',
  'harry potter and the prisoner of azkaban': 'Harry Potter e o Prisioneiro de Azkaban',
  'harry potter and the goblet of fire': 'Harry Potter e o Cálice de Fogo',
  'harry potter and the order of the phoenix': 'Harry Potter e a Ordem da Fênix',
  'harry potter and the half blood prince': 'Harry Potter e o Enigma do Príncipe',
  'harry potter and the deathly hallows part 1': 'Harry Potter e as Relíquias da Morte: Parte 1',
  'harry potter and the deathly hallows part 2': 'Harry Potter e as Relíquias da Morte: Parte 2',
  'fantastic beasts and where to find them': 'Animais Fantásticos e Onde Habitam',
  'fantastic beasts the crimes of grindelwald': 'Animais Fantásticos: Os Crimes de Grindelwald',
  'fantastic beasts the secrets of dumbledore': 'Animais Fantásticos: Os Segredos de Dumbledore',
  'the lord of the rings the fellowship of the ring': 'O Senhor dos Anéis: A Sociedade do Anel',
  'the lord of the rings the two towers': 'O Senhor dos Anéis: As Duas Torres',
  'the lord of the rings the return of the king': 'O Senhor dos Anéis: O Retorno do Rei',
  'the hobbit an unexpected journey': 'O Hobbit: Uma Jornada Inesperada',
  'the hobbit the desolation of smaug': 'O Hobbit: A Desolação de Smaug',
  'the hobbit the battle of the five armies': 'O Hobbit: A Batalha dos Cinco Exércitos',
  'star wars episode iv a new hope': 'Star Wars: Episódio IV - Uma Nova Esperança',
  'star wars episode v the empire strikes back': 'Star Wars: Episódio V - O Império Contra-Ataca',
  'star wars episode vi return of the jedi': 'Star Wars: Episódio VI - O Retorno de Jedi',
  'star wars the force awakens': 'Star Wars: O Despertar da Força',
  'star wars the last jedi': 'Star Wars: Os Últimos Jedi',
  'star wars the rise of skywalker': 'Star Wars: A Ascensão Skywalker',
  'rogue one a star wars story': 'Rogue One: Uma História Star Wars',
  'solo a star wars story': 'Han Solo: Uma História Star Wars',
  'pirates of the caribbean the curse of the black pearl': 'Piratas do Caribe: A Maldição do Pérola Negra',
  'pirates of the caribbean dead mans chest': 'Piratas do Caribe: O Baú da Morte',
  'pirates of the caribbean at worlds end': 'Piratas do Caribe: No Fim do Mundo',
  'pirates of the caribbean on stranger tides': 'Piratas do Caribe: Navegando em Águas Misteriosas',
  'pirates of the caribbean dead men tell no tales': 'Piratas do Caribe: A Vingança de Salazar',
  'the fast and the furious': 'Velozes e Furiosos',
  'fast furious': 'Velozes e Furiosos 4',
  'fast five': 'Velozes e Furiosos 5: Operação Rio',
  'fast furious 6': 'Velozes e Furiosos 6',
  'furious 7': 'Velozes e Furiosos 7',
  'the fate of the furious': 'Velozes e Furiosos 8',
  'f9': 'Velozes e Furiosos 9',
  'fast x': 'Velozes e Furiosos 10',
  'mission impossible': 'Missão: Impossível',
  'mission impossible fallout': 'Missão: Impossível - Efeito Fallout',
  'mission impossible dead reckoning part one': 'Missão: Impossível - Acerto de Contas Parte Um',
  'mission impossible the final reckoning': 'Missão: Impossível - O Acerto Final',
  'the conjuring': 'Invocação do Mal',
  'the conjuring 2': 'Invocação do Mal 2',
  'the conjuring the devil made me do it': 'Invocação do Mal 3: A Ordem do Demônio',
  'the nun': 'A Freira',
  'the nun ii': 'A Freira 2',
  'a quiet place': 'Um Lugar Silencioso',
  'a quiet place part ii': 'Um Lugar Silencioso: Parte II',
  'a quiet place day one': 'Um Lugar Silencioso: Dia Um',
  'it': 'It: A Coisa',
  'it chapter two': 'It: Capítulo Dois',
  'the exorcist': 'O Exorcista',
  'halloween': 'Halloween',
  'a nightmare on elm street': 'A Hora do Pesadelo',
  'friday the 13th': 'Sexta-Feira 13',
  'scream': 'Pânico',
  'get out': 'Corra!',
  'us': 'Nós',
  'nope': 'Não! Não Olhe!',
  'barbie': 'Barbie',
  'oppenheimer': 'Oppenheimer',
  'poor things': 'Pobres Criaturas',
  'the holdovers': 'Os Rejeitados',
  'anatomy of a fall': 'Anatomia de uma Queda',
  'killers of the flower moon': 'Assassinos da Lua das Flores',
  'the boy and the heron': 'O Menino e a Garça',
  'godzilla minus one': 'Godzilla Minus One',
  'wicked': 'Wicked',
  'moana 2': 'Moana 2',
  'the substance': 'A Substância',
  'civil war': 'Guerra Civil',
  'alien romulus': 'Alien: Romulus',
  'breaking bad': 'Breaking Bad',
  'better call saul': 'Better Call Saul',
  'the walking dead': 'The Walking Dead',
  'game of thrones': 'Game of Thrones',
  'stranger things': 'Stranger Things',
  'the last of us': 'The Last of Us',
  'the boys': 'The Boys',
  'fallout': 'Fallout',
  'the witcher': 'The Witcher',
  'lupin': 'Lupin',
  'dark': 'Dark',
  'all of us are dead': 'All of Us Are Dead',
  'the office': 'The Office',
  'friends': 'Friends',
  'how i met your mother': 'How I Met Your Mother',
  'the big bang theory': 'The Big Bang Theory',
  'two and a half men': 'Dois Homens e Meio',
  'everybody hates chris': 'Todo Mundo Odeia o Chris',
  'the fresh prince of bel air': 'Um Maluco no Pedaço',
  'that 70s show': 'That ’70s Show',
  'greys anatomy': 'Grey’s Anatomy',
  'law order': 'Law & Order',
  'law order special victims unit': 'Law & Order: Unidade de Vítimas Especiais',
  'criminal minds': 'Criminal Minds',
  'the blacklist': 'The Blacklist',
  'prison break': 'Prison Break',
  'the vampire diaries': 'Diários de um Vampiro',
  'the originals': 'Os Originais',
  'teen wolf': 'Teen Wolf',
  'pretty little liars': 'Pretty Little Liars',
  'gossip girl': 'Gossip Girl',
  'the crown': 'The Crown',
  'bridgerton': 'Bridgerton',
  'emily in paris': 'Emily em Paris',
  'the queens gambit': 'O Gambito da Rainha',
  'the umbrella academy': 'The Umbrella Academy',
  'cobra kai': 'Cobra Kai',
  'outer banks': 'Outer Banks',
  'never have i ever': 'Eu Nunca...',
  'sex education': 'Sex Education',
  'elite': 'Elite',
  'the simpsons': 'Os Simpsons',
  'family guy': 'Uma Família da Pesada',
  'south park': 'South Park',
  'rick and morty': 'Rick and Morty',
  'spongebob squarepants': 'Bob Esponja',
  'adventure time': 'Hora de Aventura',
  'the amazing world of gumball': 'O Incrível Mundo de Gumball',
  'teen titans go': 'Os Jovens Titãs em Ação!',
  'steven universe': 'Steven Universo',
  'gravity falls': 'Gravity Falls: Um Verão de Mistérios',
  'phineas and ferb': 'Phineas e Ferb',
  'the purge': 'Uma Noite de Crime',
  'the purge anarchy': 'Uma Noite de Crime: Anarquia',
  'the purge election year': '12 Horas para Sobreviver: O Ano da Eleição',
  'the first purge': 'A Primeira Noite de Crime',
  'the forever purge': 'Uma Noite de Crime: A Fronteira',
  'john wick': 'John Wick: De Volta ao Jogo',
  'john wick chapter 2': 'John Wick: Um Novo Dia para Matar',
  'john wick chapter 3 parabellum': 'John Wick 3: Parabellum',
  'john wick chapter 4': 'John Wick 4: Baba Yaga',
  'the matrix': 'Matrix',
  'the matrix reloaded': 'Matrix Reloaded',
  'the matrix revolutions': 'Matrix Revolutions',
  'the matrix resurrections': 'Matrix Resurrections',
  'mad max fury road': 'Mad Max: Estrada da Fúria',
  'alien': 'Alien, o Oitavo Passageiro',
  'aliens': 'Aliens: O Resgate',
  'alien 3': 'Alien 3',
  'alien resurrection': 'Alien: A Ressurreição',
  'prometheus': 'Prometheus',
  'alien covenant': 'Alien: Covenant',
  'predator': 'O Predador',
  'predator 2': 'O Predador 2',
  'predators': 'Predadores',
  'the predator': 'O Predador',
  'prey': 'O Predador: A Caçada',
  'the terminator': 'O Exterminador do Futuro',
  'terminator 2 judgment day': 'O Exterminador do Futuro 2: O Julgamento Final',
  'terminator 3 rise of the machines': 'O Exterminador do Futuro 3: A Rebelião das Máquinas',
  'terminator salvation': 'O Exterminador do Futuro: A Salvação',
  'terminator genisys': 'O Exterminador do Futuro: Gênesis',
  'terminator dark fate': 'O Exterminador do Futuro: Destino Sombrio',
  'die hard': 'Duro de Matar',
  'die hard 2': 'Duro de Matar 2',
  'die hard with a vengeance': 'Duro de Matar: A Vingança',
  'live free or die hard': 'Duro de Matar 4.0',
  'a good day to die hard': 'Duro de Matar: Um Bom Dia para Morrer',
  'men in black': 'Homens de Preto',
  'men in black ii': 'Homens de Preto 2',
  'men in black 3': 'Homens de Preto 3',
  'men in black international': 'Homens de Preto: Internacional',
  'ghostbusters': 'Os Caça-Fantasmas',
  'ghostbusters ii': 'Os Caça-Fantasmas 2',
  'ghostbusters afterlife': 'Ghostbusters: Mais Além',
  'ghostbusters frozen empire': 'Ghostbusters: Apocalipse de Gelo',
  'back to the future': 'De Volta para o Futuro',
  'back to the future part ii': 'De Volta para o Futuro II',
  'back to the future part iii': 'De Volta para o Futuro III',
  'raiders of the lost ark': 'Indiana Jones e os Caçadores da Arca Perdida',
  'indiana jones and the temple of doom': 'Indiana Jones e o Templo da Perdição',
  'indiana jones and the last crusade': 'Indiana Jones e a Última Cruzada',
  'indiana jones and the kingdom of the crystal skull': 'Indiana Jones e o Reino da Caveira de Cristal',
  'indiana jones and the dial of destiny': 'Indiana Jones e a Relíquia do Destino',
  'twilight': 'Crepúsculo',
  'the twilight saga new moon': 'Lua Nova',
  'the twilight saga eclipse': 'Eclipse',
  'the twilight saga breaking dawn part 1': 'Amanhecer: Parte 1',
  'the twilight saga breaking dawn part 2': 'Amanhecer: Parte 2',
  'fifty shades of grey': 'Cinquenta Tons de Cinza',
  'fifty shades darker': 'Cinquenta Tons Mais Escuros',
  'fifty shades freed': 'Cinquenta Tons de Liberdade',
  'divergent': 'Divergente',
  'insurgent': 'Insurgente',
  'allegiant': 'Convergente',
  'the maze runner': 'Maze Runner: Correr ou Morrer',
  'maze runner the scorch trials': 'Maze Runner: Prova de Fogo',
  'maze runner the death cure': 'Maze Runner: A Cura Mortal',
  'percy jackson the olympians the lightning thief': 'Percy Jackson e o Ladrão de Raios',
  'percy jackson sea of monsters': 'Percy Jackson e o Mar de Monstros',
  'the chronicles of narnia the lion the witch and the wardrobe': 'As Crônicas de Nárnia: O Leão, a Feiticeira e o Guarda-Roupa',
  'the chronicles of narnia prince caspian': 'As Crônicas de Nárnia: Príncipe Caspian',
  'the chronicles of narnia the voyage of the dawn treader': 'As Crônicas de Nárnia: A Viagem do Peregrino da Alvorada',
  'shrek 2': 'Shrek 2',
  'shrek the third': 'Shrek Terceiro',
  'shrek forever after': 'Shrek para Sempre',
  'kung fu panda': 'Kung Fu Panda',
  'madagascar': 'Madagascar',
  'ice age': 'A Era do Gelo',
  'cars': 'Carros',
  'cars 2': 'Carros 2',
  'cars 3': 'Carros 3',
  'transformers revenge of the fallen': 'Transformers: A Vingança dos Derrotados',
  'transformers dark of the moon': 'Transformers: O Lado Oculto da Lua',
  'transformers age of extinction': 'Transformers: A Era da Extinção',
  'transformers the last knight': 'Transformers: O Último Cavaleiro',
  'transformers rise of the beasts': 'Transformers: O Despertar das Feras',
  'rise of the planet of the apes': 'Planeta dos Macacos: A Origem',
  'dawn of the planet of the apes': 'Planeta dos Macacos: O Confronto',
  'war for the planet of the apes': 'Planeta dos Macacos: A Guerra',
  'godzilla vs kong': 'Godzilla vs. Kong',
  'godzilla x kong the new empire': 'Godzilla e Kong: O Novo Império',
  'sonic the hedgehog': 'Sonic: O Filme',
  'sonic the hedgehog 2': 'Sonic 2: O Filme',
  'sonic the hedgehog 3': 'Sonic 3: O Filme',
  'jumanji welcome to the jungle': 'Jumanji: Bem-Vindo à Selva',
  'jumanji the next level': 'Jumanji: Próxima Fase',
  'national treasure': 'A Lenda do Tesouro Perdido',
  'national treasure book of secrets': 'A Lenda do Tesouro Perdido: Livro dos Segredos',
  'the mummy': 'A Múmia',
  'the mummy returns': 'O Retorno da Múmia',
  'the mummy tomb of the dragon emperor': 'A Múmia: Tumba do Imperador Dragão',
  'resident evil': 'Resident Evil: O Hóspede Maldito',
  'resident evil apocalypse': 'Resident Evil 2: Apocalipse',
  'resident evil extinction': 'Resident Evil 3: A Extinção',
  'resident evil afterlife': 'Resident Evil 4: Recomeço',
  'resident evil retribution': 'Resident Evil 5: Retribuição',
  'resident evil the final chapter': 'Resident Evil 6: O Capítulo Final',
  'underworld': 'Anjos da Noite',
  'underworld evolution': 'Anjos da Noite: A Evolução',
  'underworld rise of the lycans': 'Anjos da Noite: A Rebelião',
  'underworld awakening': 'Anjos da Noite: O Despertar',
  'underworld blood wars': 'Anjos da Noite: Guerras de Sangue',
  'saw': 'Jogos Mortais',
  'final destination': 'Premonição',
  'paranormal activity': 'Atividade Paranormal',
  'insidious': 'Sobrenatural',
  'insidious chapter 2': 'Sobrenatural: Capítulo 2',
  'insidious chapter 3': 'Sobrenatural: A Origem',
  'insidious the last key': 'Sobrenatural: A Última Chave',
  'insidious the red door': 'Sobrenatural: A Porta Vermelha',
  'annabelle creation': 'Annabelle 2: A Criação do Mal',
  'annabelle comes home': 'Annabelle 3: De Volta para Casa',
  'childs play': 'Brinquedo Assassino',
  'the texas chain saw massacre': 'O Massacre da Serra Elétrica',
  'the ring': 'O Chamado',
  'the grudge': 'O Grito',
  'dont breathe': 'O Homem nas Trevas',
  'extraction': 'Resgate',
  'extraction 2': 'Resgate 2',
  'the gray man': 'Agente Oculto',
  'red notice': 'Alerta Vermelho',
  'knives out': 'Entre Facas e Segredos',
  'glass onion a knives out mystery': 'Glass Onion: Um Mistério Knives Out',
  'everything everywhere all at once': 'Tudo em Todo o Lugar ao Mesmo Tempo',
  'the fall guy': 'O Dublê',
  'you': 'Você',
  'behind her eyes': 'Por Trás de Seus Olhos',
};

const PREFIX_PT: Array<[RegExp, string]> = [
  [/^Avengers:\s*/i, 'Vingadores: '],
  [/^Spider-Man:\s*/i, 'Homem-Aranha: '],
  [/^The Hunger Games:\s*/i, 'Jogos Vorazes: '],
  [/^The Lord of the Rings:\s*/i, 'O Senhor dos Anéis: '],
  [/^The Hobbit:\s*/i, 'O Hobbit: '],
  [/^Fantastic Beasts:\s*/i, 'Animais Fantásticos: '],
  [/^Guardians of the Galaxy\s*/i, 'Guardiões da Galáxia '],
  [/^Black Panther:\s*/i, 'Pantera Negra: '],
  [/^Doctor Strange\s*/i, 'Doutor Estranho '],
  [/^Captain America:\s*/i, 'Capitão América: '],
  [/^Iron Man\s*/i, 'Homem de Ferro '],
  [/^Wonder Woman\s*/i, 'Mulher-Maravilha '],
  [/^How to Train Your Dragon\s*/i, 'Como Treinar o Seu Dragão '],
  [/^Despicable Me\s*/i, 'Meu Malvado Favorito '],
  [/^Transformers:\s*/i, 'Transformers: '],
  [/^Mission:\s*Impossible\s*/i, 'Missão: Impossível '],
  [/^The Conjuring\s*/i, 'Invocação do Mal '],
  [/^A Quiet Place\s*/i, 'Um Lugar Silencioso '],
  [/^Avatar:\s*/i, 'Avatar: '],
  [/^Joker:\s*/i, 'Coringa: '],
  [/^Venom:\s*/i, 'Venom: '],
  [/^Home Alone\s*/i, 'Esqueceram de Mim '],
  [/^The Purge:\s*/i, 'Uma Noite de Crime: '],
  [/^John Wick\s*/i, 'John Wick '],
  [/^The Matrix\s*/i, 'Matrix '],
];

export function normalizeTitleKey(title: string): string {
  return String(title || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]s\b/g, 's')
    .replace(/['’]/g, '')
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const PT_TO_EN = new Map<string, string>();
for (const [en, pt] of Object.entries(OFFICIAL_PT)) {
  const key = normalizeTitleKey(pt);
  if (!PT_TO_EN.has(key)) PT_TO_EN.set(key, en);
}

function titleCaseFromKey(key: string): string {
  return key.replace(/\b\w/g, (c) => c.toUpperCase());
}

// Par PT/original aprendido de metadado PT que já existe no app
// (Wikidata pt-br, Wikipedia PT, TMDB/iTunes BR, catálogo com título PT
// e original guardado). Nunca é tradução literal inventada: só entra
// par que uma fonte PT afirmou ser a mesma obra. Aprendido uma vez, o
// título em português vale em todas as telas e cópias (Home, busca,
// biblioteca, canal, player), não só no card principal onde o par
// apareceu, e o vínculo reconhece a fonte pelo nome nos dois idiomas.
const LEARNED_PT_STORAGE_KEY = 'yucine-titulos-pt-v1';
const learnedPtByOriginal = new Map<string, string>();
const learnedOriginalByPt = new Map<string, string>();
let learnedPtLoaded = false;

function loadLearnedPtTitles(): void {
  if (learnedPtLoaded) return;
  learnedPtLoaded = true;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = JSON.parse(localStorage.getItem(LEARNED_PT_STORAGE_KEY) || '[]') as unknown;
    if (!Array.isArray(raw)) return;
    for (const pair of raw.slice(-2500)) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [original, pt] = pair.map((value) => String(value || '').trim());
      if (!original || !pt) continue;
      learnedPtByOriginal.set(normalizeTitleKey(original), pt);
      learnedOriginalByPt.set(normalizeTitleKey(pt), original);
    }
  } catch { /* sem aparelho: vale só nesta sessão */ }
}

function saveLearnedPtTitles(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const pairs = [...learnedOriginalByPt.entries()]
      .slice(-2500)
      .map(([ptKey, original]) => [original, learnedPtByOriginal.get(normalizeTitleKey(original)) || ptKey]);
    localStorage.setItem(LEARNED_PT_STORAGE_KEY, JSON.stringify(pairs));
  } catch { /* quota: fica só na memória */ }
}

function cleanAliasTitle(title: string): string {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 2 || clean.length > 110) return '';
  if (/https?:\/\//i.test(clean) || /[@#]/.test(clean)) return '';
  if (/\.(mp4|mkv|avi|mov|webm|m4v|mp3|pdf|zip)$/i.test(clean)) return '';
  if (clean.split(/\s+/).length > 12) return '';
  return clean;
}

export function registerPtTitleAlias(originalTitle: string, ptTitle: string): void {
  const original = cleanAliasTitle(originalTitle);
  const pt = cleanAliasTitle(ptTitle);
  if (!original || !pt) return;
  const originalKey = normalizeTitleKey(original);
  const ptKey = normalizeTitleKey(pt);
  if (!originalKey || !ptKey || originalKey === ptKey) return;
  // Par invertido (original em português, "PT" em inglês) não entra.
  if (looksPortuguese(original) && !looksPortuguese(pt)) return;
  // Mapa oficial conhecido manda; aprendido não sobrescreve outro par.
  if (OFFICIAL_PT[originalKey] && normalizeTitleKey(OFFICIAL_PT[originalKey]) !== ptKey) return;
  if (PT_TO_EN.has(ptKey) && PT_TO_EN.get(ptKey) !== originalKey) return;
  loadLearnedPtTitles();
  const existingPt = learnedPtByOriginal.get(originalKey);
  const existingOriginal = learnedOriginalByPt.get(ptKey);
  if (existingPt && normalizeTitleKey(existingPt) !== ptKey) return;
  if (existingOriginal && normalizeTitleKey(existingOriginal) !== originalKey) return;
  if (existingPt && existingOriginal) return;
  learnedPtByOriginal.set(originalKey, pt);
  learnedOriginalByPt.set(ptKey, original);
  while (learnedPtByOriginal.size > 2500) {
    const oldest = learnedPtByOriginal.keys().next().value as string;
    const oldestPt = learnedPtByOriginal.get(oldest);
    learnedPtByOriginal.delete(oldest);
    if (oldestPt) learnedOriginalByPt.delete(normalizeTitleKey(oldestPt));
  }
  saveLearnedPtTitles();
}

export function officialPtTitle(title: string): string {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return clean;
  const exact = OFFICIAL_PT[normalizeTitleKey(clean)];
  if (exact) return exact;
  loadLearnedPtTitles();
  const learned = learnedPtByOriginal.get(normalizeTitleKey(clean));
  if (learned) return learned;
  // Já está em português oficial conhecido: mantém exatamente.
  if (PT_TO_EN.has(normalizeTitleKey(clean)) || learnedOriginalByPt.has(normalizeTitleKey(clean))) return clean;
  for (const [pattern, replacement] of PREFIX_PT) {
    if (pattern.test(clean)) return clean.replace(pattern, replacement).replace(/\s+/g, ' ').trim();
  }
  return clean;
}

export function originalTitleForPt(title: string): string {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  const key = PT_TO_EN.get(normalizeTitleKey(clean));
  if (key) return titleCaseFromKey(key);
  loadLearnedPtTitles();
  return learnedOriginalByPt.get(normalizeTitleKey(clean)) || '';
}

export function titleAliases(title: string): string[] {
  const clean = String(title || '').trim();
  if (!clean) return [];
  return [...new Set([clean, officialPtTitle(clean), originalTitleForPt(clean)].filter(Boolean))];
}

export function sameOfficialTitle(a: string, b: string): boolean {
  const aKeys = new Set(titleAliases(a).map(normalizeTitleKey));
  return titleAliases(b).some((alias) => aKeys.has(normalizeTitleKey(alias)));
}


const FRANCHISE_ROOTS = [
  'home alone', 'the purge', 'harry potter', 'fantastic beasts',
  'the lord of the rings', 'the hobbit', 'star wars', 'pirates of the caribbean',
  'the hunger games', 'mission impossible', 'the conjuring', 'a quiet place',
  'avengers', 'iron man', 'captain america', 'thor', 'guardians of the galaxy',
  'ant man', 'doctor strange', 'black panther', 'spider man', 'venom',
  'deadpool', 'jurassic', 'despicable me', 'how to train your dragon',
  'the secret life of pets', 'puss in boots', 'frozen', 'inside out',
  'finding', 'monsters', 'shrek', 'dune', 'avatar', 'gladiator',
  'the godfather', 'john wick', 'the matrix', 'alien', 'predator',
  'terminator', 'die hard', 'men in black', 'ghostbusters',
  'back to the future', 'indiana jones', 'the twilight saga', 'fifty shades',
  'maze runner', 'percy jackson', 'the chronicles of narnia', 'transformers',
  'planet of the apes', 'sonic the hedgehog', 'jumanji', 'national treasure',
  'the mummy', 'resident evil', 'underworld', 'insidious', 'annabelle',
  'the fast and the furious', 'fast', 'furious',
];

export interface FranchiseMember { en: string; pt: string }

const FRANCHISE_EXCEPTIONS: Record<string, string[]> = {
  'home alone': ['home sweet home alone'],
  'the purge': ['the first purge', 'the forever purge'],
  alien: ['prometheus'],
  predator: ['prey'],
  terminator: ['the terminator'],
  'die hard': ['live free or die hard', 'a good day to die hard'],
  'indiana jones': ['raiders of the lost ark'],
  'the twilight saga': ['twilight'],
  'maze runner': ['the maze runner'],
  'planet of the apes': [
    'rise of the planet of the apes', 'dawn of the planet of the apes',
    'war for the planet of the apes', 'kingdom of the planet of the apes',
  ],
  fast: [
    'the fast and the furious', 'fast five', 'furious 7',
    'the fate of the furious', 'f9',
  ],
  furious: ['the fast and the furious', 'fast five', 'the fate of the furious', 'f9'],
};

function franchiseGroupFor(query: string): FranchiseMember[] {
  const queryKey = normalizeTitleKey(query);
  if (!queryKey) return [];
  const entries = Object.entries(OFFICIAL_PT).map(([en, pt]) => ({ en, pt }));
  // Primeiro a franquia cuja obra/raiz casa exatamente com a busca
  // (PT ou EN). É isso que faz "Uma Noite de Crime" trazer também
  // "12 Horas para Sobreviver", que não compartilha palavra nenhuma.
  for (const root of FRANCHISE_ROOTS) {
    const exceptions = new Set(FRANCHISE_EXCEPTIONS[root] || []);
    const members = entries.filter(({ en }) => en === root || en.startsWith(`${root} `)
      || exceptions.has(en));
    if (members.length < 2) continue;
    const rootPt = OFFICIAL_PT[root] || '';
    const matches = queryKey === root
      || (rootPt && queryKey === normalizeTitleKey(rootPt))
      || members.some(({ en, pt }) => queryKey === en || queryKey === normalizeTitleKey(pt));
    if (matches) {
      return members
        .map(({ en, pt }) => ({ en: titleCaseFromKey(en), pt }))
        .sort((a, b) => {
          const aBase = normalizeTitleKey(a.en) === root || normalizeTitleKey(a.pt) === queryKey ? 0 : 1;
          const bBase = normalizeTitleKey(b.en) === root || normalizeTitleKey(b.pt) === queryKey ? 0 : 1;
          return aBase - bBase;
        });
    }
  }
  return [];
}

export function franchiseMembers(query: string): FranchiseMember[] {
  return franchiseGroupFor(query);
}

export function franchiseSearchTerms(query: string): string[] {
  return [...new Set(franchiseGroupFor(query).flatMap(({ en, pt }) => [pt, en]))];
}

export function cleanPtOverview(overview: string, title = '', originalTitle = ''): string {
  let text = String(overview || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pt = officialPtTitle(title);
  const originals = [...new Set([originalTitle, originalTitleForPt(pt), title]
    .map((value) => String(value || '').trim())
    .filter((value) => value && normalizeTitleKey(value) !== normalizeTitleKey(pt)))];
  for (const original of originals) {
    // "Esqueceram de Mim (Home Alone) é..." -> sem nome original.
    text = text.replace(new RegExp(`^(${escape(pt)})\\s*\\(${escape(original)}\\)\\s*`, 'i'), '$1 ');
    text = text.replace(new RegExp(`\\(\\s*(?:título original|original title)?\\s*:?\\s*${escape(original)}\\s*\\)`, 'gi'), '');
  }
  // Wikipedia costuma abrir com "(em inglês: Home Alone)" ou "(Home Alone)".
  text = text.replace(/^\s*([^()]{2,90}?)\s*\((?:em inglês|in english|título original|original title)\s*:\s*[^()]+\)\s*/i, '$1 ');
  return text.replace(/\s+([,.;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
}

export function looksPortuguese(text: string): boolean {
  const clean = ` ${normalizeTitleKey(text)} `;
  if (/[ãõçáéíóúâêôà]/i.test(text)) return true;
  // "Lucinda aos olhos do pai": aos + do já dizem português, sem acento.
  const hits = [' de ', ' da ', ' do ', ' das ', ' dos ', ' ao ', ' aos ', ' em ', ' no ', ' na ', ' nos ', ' nas ', ' uma ', ' um ', ' para ', ' pelo ', ' pela ', ' pelos ', ' pelas ', ' com ', ' sem ', ' sobre ', ' entre ', ' que ', ' sua ', ' seu ', ' minha ', ' meu ', ' dele ', ' dela ', ' isso ', ' esse ', ' essa ', ' este ', ' esta ', ' foi ', ' era ', ' tambem ', ' ja ', ' nao ', ' muito ', ' onde ', ' familia ', ' quando ', ' apos ', ' ate ', ' mais ']
    .filter((word) => clean.includes(word)).length;
  const english = [' the ', ' and ', ' with ', ' when ', ' after ', ' family ', ' young ', ' must ', ' their ', ' from ', ' in ', ' of ', ' to ', ' eyes ', ' father ', ' mother ', ' love ', ' life ', ' world ', ' night ', ' day ']
    .filter((word) => clean.includes(word)).length;
  return hits >= 2 && hits > english;
}
