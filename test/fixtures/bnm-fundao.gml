<?xml version="1.0" encoding="UTF-8"?>
<gml:FeatureCollection xmlns:gml="http://www.opengis.net/gml/3.2"
  xmlns:ad="urn:x-inspire:specification:gmlas:Addresses:3.0"
  xmlns:gn="urn:x-inspire:specification:gmlas:GeographicalNames:3.0"
  xmlns:base="urn:x-inspire:specification:gmlas:BaseTypes:3.2"
  xmlns:xlink="http://www.w3.org/1999/xlink">
  <gml:featureMember>
    <ad:ThoroughfareName gml:id="TN.1">
      <ad:name>
        <gn:GeographicalName>
          <gn:spelling>
            <gn:SpellingOfName>
              <gn:text>AV MONS SANTOS CARRETO</gn:text>
            </gn:SpellingOfName>
          </gn:spelling>
        </gn:GeographicalName>
      </ad:name>
    </ad:ThoroughfareName>
  </gml:featureMember>
  <gml:featureMember>
    <ad:ThoroughfareName gml:id="TN.2">
      <ad:name>
        <gn:GeographicalName>
          <gn:spelling>
            <gn:SpellingOfName>
              <gn:text>R DA BOAVISTA</gn:text>
            </gn:SpellingOfName>
          </gn:spelling>
        </gn:GeographicalName>
      </ad:name>
    </ad:ThoroughfareName>
  </gml:featureMember>
  <gml:featureMember>
    <ad:PostalDescriptor gml:id="PD.1">
      <ad:postCode>6230-292</ad:postCode>
      <ad:postName>
        <gn:GeographicalName>
          <gn:spelling>
            <gn:SpellingOfName>
              <gn:text>FUNDÃO</gn:text>
            </gn:SpellingOfName>
          </gn:spelling>
        </gn:GeographicalName>
      </ad:postName>
    </ad:PostalDescriptor>
  </gml:featureMember>
  <gml:featureMember>
    <ad:AdminUnitName gml:id="AU.1">
      <ad:name>
        <gn:GeographicalName>
          <gn:spelling>
            <gn:SpellingOfName>
              <gn:text>Fundão, Valverde, Donas, Aldeia de Joanes e Aldeia Nova do Cabo</gn:text>
            </gn:SpellingOfName>
          </gn:spelling>
        </gn:GeographicalName>
      </ad:name>
      <ad:nationalLevel>5thOrder</ad:nationalLevel>
      <ad:nationalCode>050411</ad:nationalCode>
    </ad:AdminUnitName>
  </gml:featureMember>
  <gml:featureMember>
    <ad:Address gml:id="AD.1">
      <ad:inspireId>
        <base:Identifier>
          <base:localId>PTCONT.0504.0001</base:localId>
          <base:namespace>PT.INE.AD</base:namespace>
        </base:Identifier>
      </ad:inspireId>
      <ad:position>
        <ad:GeographicPosition>
          <ad:geometry>
            <gml:Point srsName="urn:ogc:def:crs:EPSG::4258">
              <gml:pos>40.13774 -7.50650</gml:pos>
            </gml:Point>
          </ad:geometry>
        </ad:GeographicPosition>
      </ad:position>
      <ad:locator>
        <ad:AddressLocator>
          <ad:designator>
            <ad:LocatorDesignator>
              <ad:designator>12</ad:designator>
            </ad:LocatorDesignator>
          </ad:designator>
        </ad:AddressLocator>
      </ad:locator>
      <ad:component xlink:href="#TN.1"/>
      <ad:component xlink:href="#PD.1"/>
      <ad:component xlink:href="#AU.1"/>
    </ad:Address>
  </gml:featureMember>
  <gml:featureMember>
    <ad:Address gml:id="AD.2">
      <ad:inspireId>
        <base:Identifier>
          <base:localId>PTCONT.0504.0002</base:localId>
          <base:namespace>PT.INE.AD</base:namespace>
        </base:Identifier>
      </ad:inspireId>
      <ad:position>
        <ad:GeographicPosition>
          <ad:geometry>
            <gml:Point srsName="urn:ogc:def:crs:EPSG::4258">
              <gml:pos>40.13710 -7.50720</gml:pos>
            </gml:Point>
          </ad:geometry>
        </ad:GeographicPosition>
      </ad:position>
      <ad:locator>
        <ad:AddressLocator>
          <ad:designator>
            <ad:LocatorDesignator>
              <ad:designator>4</ad:designator>
            </ad:LocatorDesignator>
          </ad:designator>
        </ad:AddressLocator>
      </ad:locator>
      <ad:component xlink:href="#TN.2"/>
      <ad:component xlink:href="#PD.1"/>
      <ad:component xlink:href="#AU.1"/>
    </ad:Address>
  </gml:featureMember>
</gml:FeatureCollection>
